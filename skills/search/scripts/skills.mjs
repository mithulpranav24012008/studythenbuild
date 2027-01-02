// A local, searchable index of agent skills: id, description, license and popularity, never the skill
// itself. The list of repositories comes from the skills.sh sitemap; the text comes from GitHub.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cleanText, frontmatter, isAbout, skillDirs } from './lib.mjs';
import { checkSpace, embed, openDb, readReady, similar, writeReady } from './repos.mjs';
export { cleanText };

export const skillsPath = () => process.env.STUDYTHENBUILD_SKILLS || join(homedir(), '.cache/studythenbuild/skills.db');
const PER_REPO = 600; // a few repositories hold thousands of copied or generated skills

export const openSkills = (path = skillsPath()) => openDb(path, `
  CREATE TABLE IF NOT EXISTS skills (
    id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, stars INTEGER, place INTEGER, license TEXT, description TEXT, vec BLOB);
  CREATE TABLE IF NOT EXISTS done (range TEXT PRIMARY KEY, at TEXT);
  CREATE VIRTUAL TABLE IF NOT EXISTS skill_words USING fts5(name, description, content='skills', content_rowid='id', tokenize='porter unicode61');
  CREATE TRIGGER IF NOT EXISTS skill_added AFTER INSERT ON skills BEGIN
    INSERT INTO skill_words(rowid, name, description) VALUES (new.id, new.name, new.description); END;
  CREATE TRIGGER IF NOT EXISTS skill_removed AFTER DELETE ON skills BEGIN
    INSERT INTO skill_words(skill_words, rowid, name, description) VALUES ('delete', old.id, old.name, old.description); END;
  CREATE TRIGGER IF NOT EXISTS skill_changed AFTER UPDATE OF name, description ON skills BEGIN
    INSERT INTO skill_words(skill_words, rowid, name, description) VALUES ('delete', old.id, old.name, old.description);
    INSERT INTO skill_words(rowid, name, description) VALUES (new.id, new.name, new.description); END;`);

/** The skills in one repository, one entry per name: agents' mirror folders hold the same skill again. */
export function skillsIn(paths) {
  const byName = new Map();
  const order = (a, b) => a.startsWith('.') - b.startsWith('.') || a.split('/').length - b.split('/').length || a.localeCompare(b);
  for (const dir of skillDirs(paths).filter((d) => !/(^|\/)(node_modules|test|tests|fixtures|template|templates)(\/|$)/i.test(d)).sort(order)) {
    const name = dir.split('/').pop();
    if (!byName.has(name)) byName.set(name, dir);
  }
  return [...byName].map(([name, dir]) => ({ name, dir }));
}

/** Repositories named in the sitemap, and the popularity place of each skill it lists. */
export async function readSitemap(text) {
  const locs = async (url) => [...(await text(url)).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const maps = await locs('https://www.skills.sh/sitemap.xml');
  const pages = (await Promise.all(maps.filter((u) => /sitemap-(owners|skills)/.test(u)).map(locs))).flat().map((u) => new URL(u).pathname.slice(1).toLowerCase());
  const places = new Map();
  const repos = new Set();
  for (const p of pages) if (p.split('/').length === 3 && !places.has(p)) { places.set(p, places.size + 1); repos.add(p.split('/').slice(0, 2).join('/')); }
  for (const p of pages) if (p.split('/').length === 2) repos.add(p);
  return { places, repos: [...repos] };
}

export async function collectSkills(db, { repos, places, tree, graphql, log, path = skillsPath(), seen }) {
  const isDone = db.prepare("SELECT 1 FROM done WHERE range = ? AND at > date('now', '-30 days')");
  const markDone = db.prepare("INSERT OR REPLACE INTO done VALUES (?, date('now'))");
  const put = db.prepare(`INSERT INTO skills (name, stars, place, license, description) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET stars = excluded.stars, place = excluded.place, license = excluded.license,
      vec = CASE WHEN description IS excluded.description THEN vec END, description = excluded.description`);
  const queue = repos.filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r) && !isDone.get(r.toLowerCase()));
  const total = queue.length;
  let finished = 0;
  const worker = async () => {
    for (let batch = queue.splice(0, 8); batch.length; batch = queue.splice(0, 8)) {
      if (path !== ':memory:') checkSpace(path);
      const files = (await Promise.all(batch.map(async (repo) => skillsIn(await tree(repo)).slice(0, PER_REPO).map((s) => ({ repo, ...s }))))).flat();
      for (let i = 0; i < files.length; i += 40) {
        const part = files.slice(i, i + 40);
        const groups = [...Map.groupBy(part, (f) => f.repo)];
        const data = await graphql(`{ ${groups.map(([repo, list], g) => { const [o, n] = repo.split('/'); return `r${g}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(n)}) { nameWithOwner stargazerCount isArchived licenseInfo { spdxId } ${list.map((f, k) => `f${k}: object(expression: ${JSON.stringify(`HEAD:${f.dir ? `${f.dir}/` : ''}SKILL.md`)}) { ... on Blob { text } }`).join(' ')} }`; }).join(' ')} }`, { partial: true });
        db.exec('BEGIN');
        groups.forEach(([, list], g) => {
          const r = data?.[`r${g}`];
          if (!r || r.isArchived) return;
          list.forEach((f, k) => {
            const fm = frontmatter(r[`f${k}`]?.text ?? '');
            const description = cleanText(fm.description);
            if (!description) return; // without one, an agent could not use the skill either
            const name = f.name ? `${r.nameWithOwner}/${f.name}` : r.nameWithOwner;
            const place = places.get(name.toLowerCase()) ?? places.get(`${r.nameWithOwner}/${fm.name}`.toLowerCase()) ?? null;
            seen?.add(name);
            put.run(name, r.stargazerCount, place, cleanText(fm.license).slice(0, 60) || (r.licenseInfo?.spdxId ?? null), description);
          });
        });
        db.exec('COMMIT');
      }
      for (const r of batch) markDone.run(r.toLowerCase());
      if (Math.floor(finished / 400) !== Math.floor((finished += batch.length) / 400)) log(`${finished} of ${total} repositories, ${db.prepare('SELECT count(*) c FROM skills').get().c} skills`);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
}

const repoOf = (skill) => skill.split('/').slice(0, 2).join('/').toLowerCase();

/**
 * Brings a ready-made index up to date. Only repositories that changed since then are read again; the
 * others get their new stars and place. Skills and repositories that are gone are dropped.
 */
export async function refreshSkills(db, { repos, places, tree, graphql, log, path }) {
  const { at, skills: before } = skillsInfo(db);
  const since = new Date(Date.parse(at) - 2 * 864e5).toISOString();
  const known = Map.groupBy(db.prepare('SELECT id, name FROM skills').all(), (s) => repoOf(s.name));
  const all = [...new Set([...repos.map((r) => r.toLowerCase()), ...known.keys()])].filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r));
  const facts = db.prepare('UPDATE skills SET stars = ?, place = coalesce(?, place) WHERE id = ?');
  const remove = db.prepare('DELETE FROM skills WHERE id = ?');
  const read = [];
  const queue = Array.from({ length: Math.ceil(all.length / 40) }, (_, i) => all.slice(i * 40, i * 40 + 40));
  const worker = async () => {
    for (let batch = queue.shift(); batch; batch = queue.shift()) {
      const data = await graphql(`{ ${batch.map((r, i) => { const [o, n] = r.split('/'); return `r${i}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(n)}) { nameWithOwner pushedAt stargazerCount isArchived }`; }).join(' ')} }`, { partial: true });
      db.exec('BEGIN');
      batch.forEach((repo, i) => {
        const r = data[`r${i}`];
        const mine = known.get(repo) ?? [];
        if (!r || r.isArchived || r.nameWithOwner.toLowerCase() !== repo) for (const s of mine) remove.run(s.id); // gone, or renamed: read below under its new name
        if (!r || r.isArchived) return;
        const now = r.nameWithOwner.toLowerCase();
        if (now === repo && mine.length && r.pushedAt < since) for (const s of mine) facts.run(r.stargazerCount, places.get(s.name.toLowerCase()) ?? null, s.id);
        else read.push(now);
      });
      db.exec('COMMIT');
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  const changed = [...new Set(read)];
  log(`${changed.length} of ${all.length} repositories are new or changed`);

  const seen = new Set();
  const failed = new Set();
  const safeTree = (repo) => tree(repo).catch((e) => { failed.add(repo); if (failed.size > 20 + changed.length * 0.05) throw new Error(`too many repositories could not be read; the last was ${repo}: ${e.message}`); return []; });
  await collectSkills(db, { repos: changed, places, tree: safeTree, graphql, log, path, seen });
  db.exec('BEGIN');
  for (const repo of changed) if (!failed.has(repo)) for (const s of known.get(repo) ?? []) if (!seen.has(s.name)) remove.run(s.id);
  db.exec('COMMIT');
  if (failed.size) log(`${failed.size} repositories could not be read and keep their old entries`);
  log(`${dropCopies(db)} copies removed`);
  const after = skillsInfo(db).skills;
  if (after < before * 0.8) throw new Error(`only ${after} of ${before} skills are left, so something is wrong`);
}

/** Copies of one skill in several repositories: keep the most used one. */
export function dropCopies(db) {
  const seen = new Set();
  const remove = db.prepare('DELETE FROM skills WHERE id = ?');
  let n = 0;
  db.exec('BEGIN');
  for (const s of db.prepare('SELECT id, name, description FROM skills ORDER BY place IS NULL, place, stars DESC, name').all()) {
    const key = `${s.name.split('/').pop().toLowerCase()} ${s.description.slice(0, 160).toLowerCase()}`;
    if (seen.has(key)) { remove.run(s.id); n++; } else seen.add(key);
  }
  db.exec('COMMIT');
  return n;
}

export const skillText = (s) => `${s.name.split('/').pop().replace(/[-_.]/g, ' ')}. ${s.description}`;

// A skill's own place in the directory says more than its repository's stars, which every skill in a big
// collection shares.
const popularity = (s) => 0.85 * (s.place ? 1 - Math.log10(s.place) / 5 : 0) + 0.15 * Math.min(1, Math.log10((s.stars ?? 0) + 1) / 5);
const LEAD = 0.6; // below this closeness, "close in meaning" is noise
const LEARNED_LEAD = 0.38; // the same, for meaning learned without Ollama
const phrase = (s) => ` ${s.toLowerCase().split(/[^\p{L}\p{N}+#]+/u).filter(Boolean).map((w) => w.replace(/(?<=\w{3})s$/, '')).join(' ')} `;
const KIND = { table: 'skills', words: 'skill_words', weigh: '5, 2', facts: 'stars, place', columns: 'name, stars, place, license, description', popular: (r) => 0.3 * popularity(r) };

/**
 * Skills for one technology. Those named after it come first, then those that mention it, then those
 * that are only close in meaning. `named` tells the caller which are certain.
 */
export async function findSkills(db, term, { limit = 5, embedder = embed } = {}) {
  const { rows, meaning, learned, why } = await similar(db, term, { limit: 400, embedder, kind: KIND });
  const phrasings = term.split('|').map((p) => p.trim()).filter(Boolean);
  const tier = (r) => (phrasings.some((p) => isAbout(p, r.name)) ? 2 : phrasings.some((p) => phrase(r.description).includes(phrase(p))) ? 1 : 0);
  const ranked = rows.map((r) => ({ ...r, tier: tier(r) })).filter((r) => r.tier || (r.close ?? 1) >= (learned ? LEARNED_LEAD : LEAD)).sort((a, b) => b.tier - a.tier || b.score - a.score);
  return { meaning, learned, why, rows: ranked.slice(0, limit), named: ranked.filter((r) => r.tier === 2).length };
}

export function skillsInfo(db) {
  return { ...db.prepare("SELECT count(*) skills, count(vec) vectors, count(DISTINCT substr(name, 1, instr(substr(name, instr(name, '/') + 1) || '/', '/') + instr(name, '/') - 1)) repos FROM skills").get(), at: db.prepare('SELECT max(at) at FROM done').get().at };
}

export const exportSkills = (db, file) => writeReady(file, skillsInfo(db).at,
  db.prepare('SELECT name, stars, place, license, description, vec FROM skills ORDER BY name').iterate(), (s) => [s.name, s.stars, s.place, s.license, s.description]);

export const importSkills = (data, path = skillsPath()) => readReady(data, path, {
  open: openSkills, sql: 'INSERT OR IGNORE INTO skills (name, stars, place, license, description, vec) VALUES (?, ?, ?, ?, ?, ?)',
  row: ([name, stars, place, license, description]) => /^[\w.-]+\/[\w.-]+(\/[^\s@]+)?$/.test(name)
    && [name, Number(stars) || 0, Number(place) || null, license ? cleanText(license) : null, cleanText(description)],
});
export const haveSkills = () => existsSync(skillsPath());
