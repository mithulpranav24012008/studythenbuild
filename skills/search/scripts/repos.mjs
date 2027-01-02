// A local, searchable index of popular GitHub repositories: names, descriptions, topics and short
// README excerpts, never source code. Keyword search uses SQLite. Search by meaning is added when
// Ollama runs here with the model below. Without it, the meaning of each word is learned from the
// index itself, which finds nearly as much and needs nothing installed.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { cleanText, plainText } from './lib.mjs';

export const MODEL = 'nomic-embed-text';
export const DIMS = 256; // the model's vectors may be cut short; this keeps the index small
const OLLAMA = process.env.OLLAMA_HOST?.startsWith('http') ? process.env.OLLAMA_HOST : 'http://127.0.0.1:11434';
const AT_ONCE = 5; // requests to GitHub; many more would trip its limit on parallel work
const KEEP_FREE = 300 * 2 ** 20;
export const indexPath = () => process.env.STUDYTHENBUILD_INDEX || join(homedir(), '.cache/studythenbuild/repos.db');

// Ready-made indexes, so nobody has to collect for hours. The release keeps its name; its files are replaced.
export const readyMade = (kind) => `https://github.com/mithulpranav24012008/studythenbuild/releases/download/skills-index/${kind}.jsonl.gz`;

// Node has SQLite since 22.5, but only from 22.16 on with the text search that the indexes need.
const NO_LISTS = `the local index needs Node 22.16 or newer; this is ${process.version}. Everything else works without it`;
/** Whether this Node can use the indexes. Tries it, as some versions in between cannot. */
export async function canSearch() {
  try { (await openDb(':memory:', 'CREATE VIRTUAL TABLE t USING fts5(x);')).close(); return true; } catch { return false; }
}

export async function openDb(path, schema) {
  // Node warns that its built-in SQLite is experimental; that is noise here.
  const emit = process.emitWarning;
  process.emitWarning = () => {};
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); }
  catch { throw new Error(NO_LISTS); }
  finally { process.emitWarning = emit; }
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (!db.prepare("SELECT 1 FROM pragma_module_list WHERE name = 'fts5'").get()) { db.close(); throw new Error(NO_LISTS); }
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${schema}`);
  return db;
}

export const openIndex = (path = indexPath()) => openDb(path, `
    CREATE TABLE IF NOT EXISTS repos (
      id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, stars INTEGER, language TEXT, license TEXT, pushed TEXT,
      description TEXT, topics TEXT, readme TEXT, vec BLOB);
    CREATE TABLE IF NOT EXISTS done (range TEXT PRIMARY KEY, at TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(name, description, topics, readme, content='repos', content_rowid='id', tokenize='porter unicode61');
    CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON repos BEGIN
      INSERT INTO words(rowid, name, description, topics, readme) VALUES (new.id, new.name, new.description, new.topics, new.readme); END;
    CREATE TRIGGER IF NOT EXISTS removed AFTER DELETE ON repos BEGIN
      INSERT INTO words(words, rowid, name, description, topics, readme) VALUES ('delete', old.id, old.name, old.description, old.topics, old.readme); END;
    CREATE TRIGGER IF NOT EXISTS changed AFTER UPDATE OF name, description, topics, readme ON repos BEGIN
      INSERT INTO words(words, rowid, name, description, topics, readme) VALUES ('delete', old.id, old.name, old.description, old.topics, old.readme);
      INSERT INTO words(rowid, name, description, topics, readme) VALUES (new.id, new.name, new.description, new.topics, new.readme); END;`);

export function saveRepos(db, rows) {
  // Text that changed needs a new vector; stars and dates alone do not.
  const put = db.prepare(`INSERT INTO repos (name, stars, language, license, pushed, description, topics) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET stars = excluded.stars, language = excluded.language, license = excluded.license, pushed = excluded.pushed,
      vec = CASE WHEN description IS excluded.description AND topics IS excluded.topics THEN vec END, description = excluded.description, topics = excluded.topics`);
  db.exec('BEGIN');
  try { for (const r of rows) put.run(r.name, r.stars, r.language, r.license, r.pushed, r.description, r.topics); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

const clip = (s, n) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const fields = 'nameWithOwner description stargazerCount pushedAt primaryLanguage { name } licenseInfo { spdxId } repositoryTopics(first: 15) { nodes { topic { name } } }';
const toRow = (n) => ({
  name: n.nameWithOwner, stars: n.stargazerCount, language: n.primaryLanguage?.name ?? null, license: n.licenseInfo?.spdxId ?? null,
  pushed: n.pushedAt?.slice(0, 10) ?? null, description: cleanText(n.description, 350), topics: n.repositoryTopics.nodes.map((t) => t.topic.name).join(' '),
});

/** Star ranges that hold at most 1,000 repositories each, the most GitHub returns for one search. */
export async function splitRanges(count, low, high) {
  const n = await count(low, high);
  if (n <= 1000 || low === high) return [{ low, high, n }];
  // Repositories thin out quickly as stars rise, so split on a ratio, not in the middle.
  const mid = high === Infinity ? low * 2 : Math.max(low, Math.min(high - 1, Math.floor(Math.sqrt(low * high))));
  return [...await splitRanges(count, mid + 1, high), ...await splitRanges(count, low, mid)];
}
const label = (low, high) => (high === Infinity ? `>=${low}` : low === high ? `${low}` : `${low}..${high}`);

const freeBytes = (path) => { const s = statfsSync(dirname(path)); return s.bavail * s.bsize; };
export function checkSpace(path) {
  if (freeBytes(path) < KEEP_FREE) throw new Error(`stopped: less than ${KEEP_FREE / 2 ** 20} MB of disk space is free. What was collected so far is kept.`);
}

export async function collect(db, { graphql, minStars, readmes, log, path = indexPath(), seen }) {
  const filter = 'archived:false';
  const count = async (low, high) => (await graphql(`{ search(query: "stars:${label(low, high)} ${filter}", type: REPOSITORY, first: 1) { repositoryCount } }`)).search.repositoryCount;
  const isDone = db.prepare("SELECT 1 FROM done WHERE range = ? AND at > date('now', '-30 days')");
  const markDone = db.prepare("INSERT OR REPLACE INTO done VALUES (?, date('now'))");
  const total = () => db.prepare('SELECT count(*) c FROM repos').get().c;

  // Work down in bands, so the most popular come first and a stopped run can go on where it was.
  const bands = [];
  for (let low = 16000, high = Infinity; high >= minStars; high = low - 1, low = Math.max(minStars, Math.floor(low / 1.4))) { if (low <= high) bands.push([Math.max(low, minStars), high]); if (low <= minStars) break; }
  for (const [low, high] of bands) {
    if (isDone.get(label(low, high))) continue;
    const queue = (await splitRanges(count, low, high)).filter((r) => r.n);
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const range = label(r.low, r.high);
        if (isDone.get(range)) continue;
        for (let cursor = null; ;) {
          checkSpace(path);
          const { search } = await graphql(`{ search(query: "stars:${range} ${filter} sort:stars", type: REPOSITORY, first: 100${cursor ? `, after: "${cursor}"` : ''}) { pageInfo { hasNextPage endCursor } nodes { ... on Repository { ${fields} } } } }`);
          const rows = search.nodes.filter((n) => n?.nameWithOwner).map(toRow);
          saveRepos(db, rows);
          for (const r of rows) seen?.add(r.name);
          if (!search.pageInfo.hasNextPage) break;
          cursor = search.pageInfo.endCursor;
        }
        markDone.run(range);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    markDone.run(label(low, high));
    log(`${total()} repositories, down to ${low} stars`);
  }

  if (!readmes) return;
  const todo = db.prepare('SELECT id, name FROM repos WHERE readme IS NULL AND stars >= ? ORDER BY stars DESC').all(readmes);
  const set = db.prepare('UPDATE repos SET readme = ?, vec = NULL WHERE id = ?');
  let n = 0;
  const readmeWorker = async () => {
    for (let batch = todo.splice(0, 40); batch.length; batch = todo.splice(0, 40)) {
      checkSpace(path);
      const data = await graphql(`{ ${batch.map((r, i) => { const [o, name] = r.name.split('/'); return `r${i}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(name)}) { object(expression: "HEAD:README.md") { ... on Blob { text } } }`; }).join(' ')} }`, { partial: true });
      db.exec('BEGIN');
      batch.forEach((r, i) => set.run(excerpt(data?.[`r${i}`]?.object?.text), r.id));
      db.exec('COMMIT');
      if ((n += batch.length) % 2000 < 40) log(`${n} README excerpts`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, readmeWorker));
}

/** Brings a ready-made index up to date: reads every repository again and drops those that are gone. */
export async function refreshRepos(db, options) {
  const before = db.prepare('SELECT name FROM repos').all();
  const seen = new Set();
  await collect(db, { ...options, seen });
  if (seen.size < before.length * 0.8) throw new Error(`only ${seen.size} of ${before.length} repositories were found again, so something is wrong; nothing was changed`);
  const remove = db.prepare('DELETE FROM repos WHERE name = ?');
  let gone = 0;
  db.exec('BEGIN');
  for (const { name } of before) if (!seen.has(name)) { remove.run(name); gone++; }
  db.exec('COMMIT');
  options.log(`${gone} repositories removed: deleted, renamed, archived or fewer stars`);
}

/** The first sentences of a README, without badges, code, tables or link addresses. */
export function excerpt(md) {
  const text = plainText((md ?? '').slice(0, 20_000).replace(/```[\s\S]*?(```|$)/g, ' '))
    .replace(/https?:\/\/\S+/g, ' ').replace(/^\s*[|>].*$/gm, ' ').replace(/[#*_`~=]+/g, ' ').replace(/&\w+;/g, ' ');
  return clip(text, 600);
}

export async function embed(texts, kind) {
  const res = await fetch(`${OLLAMA}/api/embed`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ model: MODEL, input: texts.map((t) => `search_${kind}: ${t}`), truncate: true }),
  });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  return (await res.json()).embeddings.map(pack);
}
/**
 * Runs `work` with Ollama available when it is installed here. If it was not running, it is started for
 * this one job and stopped again, so nothing stays in memory. Set STUDYTHENBUILD_OLLAMA=off to prevent it.
 */
export async function withOllama(work) {
  const up = () => fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
  let child;
  if (process.env.STUDYTHENBUILD_OLLAMA !== 'off' && /\/\/(127\.0\.0\.1|localhost)[:/]?/.test(OLLAMA) && !await up()) {
    child = spawn('ollama', ['serve'], { stdio: 'ignore' });
    let gone = false;
    child.on('error', () => { gone = true; }).on('exit', () => { gone = true; });
    for (let i = 0; i < 60 && !gone && !await up(); i++) await new Promise((r) => setTimeout(r, 250));
  }
  const stop = () => child?.kill();
  const quit = () => { stop(); process.exit(130); };
  process.once('exit', stop).once('SIGINT', quit).once('SIGTERM', quit);
  try { return await work(); } finally { stop(); process.off('exit', stop).off('SIGINT', quit).off('SIGTERM', quit); }
}
/** Cut to DIMS, scaled to length 1, one signed byte per number. */
export function pack(v) {
  const cut = v.slice(0, DIMS);
  const size = Math.hypot(...cut) || 1;
  return Int8Array.from(cut, (x) => Math.round(Math.max(-1, Math.min(1, x / size)) * 127));
}

const repoText = (r) => `${r.name.split('/')[1].replace(/[-_.]/g, ' ')}. ${r.description ?? ''} ${r.topics ?? ''}. ${clip(r.readme, 400)}`;
export async function addVectors(db, log, { table = 'repos', text = repoText } = {}) {
  try { await embed(['test'], 'query'); } catch { log(`No meaning search: start Ollama and run "ollama pull ${MODEL}", then run this again. Keyword search works without it.`); return; }
  const next = db.prepare(`SELECT * FROM ${table} WHERE vec IS NULL ORDER BY stars DESC LIMIT 64`);
  const set = db.prepare(`UPDATE ${table} SET vec = ? WHERE id = ?`);
  let n = 0;
  for (let rows = next.all(); rows.length; rows = next.all()) {
    const vectors = await embed(rows.map(text), 'document');
    db.exec('BEGIN');
    rows.forEach((r, i) => set.run(new Uint8Array(vectors[i].buffer), r.id));
    db.exec('COMMIT');
    if ((n += rows.length) % 6400 === 0) log(`${n} compared by meaning`);
  }
}

const STOP = new Set('a an and are as at be by for from i in into is it like make my of on or that the to wanna want with app'.split(' '));
export const ftsQuery = (text) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}+#]+/gu) ?? [])].filter((w) => !STOP.has(w)).map((w) => `"${w}"`).join(' OR ');

// How much each part counts next to closeness of meaning (0 to 1). Chosen on 30 test descriptions and
// confirmed on 30 others. Stars stop counting at 50,000, or famous repositories turn up everywhere.
const WORDS = 0.2;
const STARS = 0.1;
// The same without Ollama, where closeness is rougher and has a smaller range, chosen and confirmed the same way.
const LEARNED = { words: 0.3, popular: 2.5, sample: 200, least: 1000 };
const fame = (stars) => Math.min(1.7, Math.log10((stars ?? 0) + 1) - 3);

const REPOS = { table: 'repos', words: 'words', weigh: '3, 5, 5, 1', facts: 'stars', columns: 'name, stars, language, license, pushed, description, topics', popular: (r) => STARS * fame(r.stars) };

/**
 * What a text means, without a language model. Every entry of the index already has a vector, so a word
 * means the average of the entries that use it most, and a text the sum of its words, rare ones counting
 * more. Returns null when the index is too small to learn from.
 */
const loaded = new WeakMap();
function vectorsOf(db, kind) {
  if (loaded.has(db)) return loaded.get(db);
  const rows = db.prepare(`SELECT id, vec FROM ${kind.table} WHERE vec IS NOT NULL`).all();
  const at = new Map();
  const all = new Int8Array(rows.length * DIMS);
  const mean = new Float64Array(DIMS);
  rows.forEach(({ id, vec }, i) => {
    at.set(id, i * DIMS);
    all.set(new Int8Array(vec.buffer, vec.byteOffset, DIMS), i * DIMS);
  });
  for (let i = 0; i < all.length; i++) mean[i % DIMS] += all[i] / rows.length;
  const made = { at, all, mean };
  loaded.set(db, made);
  return made;
}
function learn(db, kind, phrasings, least) {
  const { at, all, mean } = vectorsOf(db, kind);
  if (at.size < least) return null;
  const users = db.prepare(`SELECT rowid id FROM ${kind.words} WHERE ${kind.words} MATCH ? ORDER BY bm25(${kind.words}, ${kind.weigh}) LIMIT ${LEARNED.sample}`);
  const count = db.prepare(`SELECT count(*) c FROM ${kind.words} WHERE ${kind.words} MATCH ?`);
  const sum = new Float64Array(DIMS);
  const words = new Map();
  for (const p of phrasings) for (const w of ftsQuery(p).split(' OR ').filter(Boolean)) words.set(w, (words.get(w) ?? 0) + 1);
  for (const [word, times] of words) {
    const ids = users.all(word).filter((r) => at.has(r.id));
    if (!ids.length) continue;
    const rare = Math.log((at.size + 1) / (count.get(word).c + 1));
    for (const { id } of ids) for (let i = 0, o = at.get(id); i < DIMS; i++) sum[i] += times * Math.max(0, rare) * (all[o + i] - mean[i]) / ids.length;
  }
  const size = Math.hypot(...sum);
  if (!size) return null;
  const close = new Map();
  for (const [id, o] of at) {
    let dot = 0;
    for (let i = 0; i < DIMS; i++) dot += sum[i] * (all[o + i] - mean[i]);
    close.set(id, dot / size / 127);
  }
  return close;
}

/**
 * Finds repositories for one need. People rarely use the words a project uses about itself, so the text
 * may hold several phrasings, "wish | how a project would say it | another way"; their scores are averaged.
 */
export async function similar(db, text, { limit = 12, embedder = embed, kind = REPOS, least = LEARNED.least } = {}) {
  const phrasings = [...new Set(text.split('|').map((p) => p.trim()).filter(Boolean))];
  if (!phrasings.length) return { meaning: false, learned: false, why: 'the description is empty', rows: [] };
  const words = new Map();
  const match = db.prepare(`SELECT rowid id, -bm25(${kind.words}, ${kind.weigh}) score FROM ${kind.words} WHERE ${kind.words} MATCH ?`);
  for (const query of phrasings.map(ftsQuery).filter(Boolean)) {
    const found = match.all(query);
    const best = found.reduce((a, r) => Math.max(a, r.score), 0) || 1;
    for (const r of found) words.set(r.id, (words.get(r.id) ?? 0) + r.score / best / phrasings.length);
  }
  let close = new Map();
  let learned = false;
  let why = 'the index has no meaning data yet';
  if (db.prepare(`SELECT 1 FROM ${kind.table} WHERE vec IS NOT NULL LIMIT 1`).get()) {
    try {
      const vectors = await embedder(phrasings, 'query');
      const sum = new Float64Array(DIMS);
      for (const v of vectors) for (let i = 0; i < DIMS; i++) sum[i] += v[i] / vectors.length / 127 ** 2;
      for (const { id, vec } of db.prepare(`SELECT id, vec FROM ${kind.table} WHERE vec IS NOT NULL`).iterate()) {
        let dot = 0;
        for (let i = 0; i < DIMS; i++) dot += sum[i] * ((vec[i] << 24) >> 24);
        close.set(id, dot);
      }
    } catch {
      why = 'Ollama is not running';
      const made = learn(db, kind, phrasings, least);
      if (made) { close = made; learned = true; }
    }
  }
  const meaning = close.size > 0 && !learned;
  // A repository not yet compared by meaning counts as average, so its words can still bring it up.
  const average = close.size ? [...close.values()].reduce((a, b) => a + b, 0) / close.size : 0;
  const scored = [];
  for (const row of db.prepare(`SELECT id, ${kind.facts} FROM ${kind.table}`).iterate()) {
    const { id } = row;
    if (!close.has(id) && !words.has(id)) continue;
    scored.push({ id, close: close.get(id) ?? null, score: (close.get(id) ?? average) + (learned ? LEARNED.words : WORDS) * (words.get(id) ?? 0) + (learned ? LEARNED.popular : 1) * kind.popular(row) });
  }
  const get = db.prepare(`SELECT ${kind.columns} FROM ${kind.table} WHERE id = ?`);
  return { meaning, learned, why, rows: scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ id, score, close: c }) => ({ ...get.get(id), score, close: c })) };
}

export function indexInfo(db, path = indexPath()) {
  const r = db.prepare('SELECT count(*) repos, min(stars) lowest, count(readme) readmes, count(vec) vectors FROM repos').get();
  const at = db.prepare('SELECT max(at) at FROM done').get().at;
  return { ...r, at, mb: path !== ':memory:' && existsSync(path) ? Math.round(statSync(path).size / 2 ** 20) : 0 };
}

/** Writes an index as one compressed file: a line about it, then a line per entry with its vector last. */
export function writeReady(file, at, rows, fields) {
  const lines = [JSON.stringify({ format: 1, dims: DIMS, at })];
  for (const r of rows) lines.push(JSON.stringify([...fields(r), r.vec && Buffer.from(r.vec).toString('base64')]));
  writeFileSync(file, gzipSync(lines.join('\n'), { level: 9 }));
  return lines.length - 1;
}

/** Builds an index from such a file, in a new file that replaces the old one only when complete. */
export async function readReady(data, path, { open, sql, row }) {
  const [head, ...lines] = gunzipSync(data, { maxOutputLength: 400 * 2 ** 20 }).toString('utf8').split('\n');
  const { format, dims, at } = JSON.parse(head);
  if (format !== 1 || dims !== DIMS || !/^\d{4}-\d\d-\d\d$/.test(at)) throw new Error('the ready-made index has a format this version does not know; update studythenbuild');
  const part = `${path}.part`;
  for (const end of ['', '-wal', '-shm']) rmSync(part + end, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  const db = await open(part);
  try {
    const put = db.prepare(sql);
    db.exec('BEGIN');
    for (const line of lines) {
      const entry = JSON.parse(line);
      const vec = entry.pop();
      const values = row(entry);
      if (!values) continue;
      const bytes = vec ? Buffer.from(vec, 'base64') : null;
      put.run(...values, bytes?.length === DIMS ? new Uint8Array(bytes) : null);
    }
    db.prepare('INSERT INTO done VALUES (?, ?)').run('ready-made', at);
    db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE');
  } finally { db.close(); }
  for (const end of ['-wal', '-shm']) rmSync(path + end, { force: true });
  renameSync(part, path);
}

// README excerpts stay out of the file: they are other people's prose, and the vectors keep their meaning.
export const exportRepos = (db, file) => writeReady(file, indexInfo(db).at,
  db.prepare('SELECT name, stars, language, license, pushed, description, topics, vec FROM repos ORDER BY name').iterate(), (r) => [r.name, r.stars, r.language, r.license, r.pushed, r.description, r.topics]);

const textOrNull = (s) => (s ? cleanText(s) : null);
export const importRepos = (data, path = indexPath()) => readReady(data, path, {
  open: openIndex, sql: 'INSERT OR IGNORE INTO repos (name, stars, language, license, pushed, description, topics, vec) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  row: ([name, stars, language, license, pushed, description, topics]) => /^[\w.-]+\/[\w.-]+$/.test(name)
    && [name, Number(stars) || 0, textOrNull(language), textOrNull(license), /^\d{4}-\d\d-\d\d$/.test(pushed) ? pushed : null, cleanText(description), cleanText(topics, 800)],
});

/** The date of an index that came ready-made and is over 30 days old, or null. One collected here is never replaced. */
export async function outdated(path, open) {
  if (!existsSync(path)) return null;
  const db = await open(path);
  try {
    const { at, own } = db.prepare("SELECT max(at) at, sum(range <> 'ready-made') own FROM done").get();
    return at && !own && Date.now() - Date.parse(at) > 30 * 864e5 ? at : null;
  } finally { db.close(); }
}
