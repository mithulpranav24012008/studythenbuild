import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DIMS, collect, excerpt, exportRepos, ftsQuery, importRepos, indexInfo, openIndex, outdated, pack, refreshRepos, saveRepos, similar, splitRanges } from '../skills/search/scripts/repos.mjs';

// Tests never reach a real Ollama: this stands for one that is not running.
const off = { embedder: async () => { throw new Error('off'); } };
const row = (name, stars, description, topics = '') => ({ name, stars, language: 'TypeScript', license: 'MIT', pushed: '2026-01-01', description, topics });

test('ranges never hold more than GitHub returns, and leave no gaps', async () => {
  const stars = Array.from({ length: 30_000 }, (_, i) => Math.floor(1000 + 3e6 / (i + 1)));
  const count = async (low, high) => stars.filter((s) => s >= low && s <= high).length;
  const ranges = await splitRanges(count, 1000, Infinity);
  assert.equal(ranges.reduce((a, r) => a + r.n, 0), stars.length);
  for (const r of ranges) assert.ok(r.n <= 1000 || r.low === r.high);
  const sorted = ranges.toSorted((a, b) => a.low - b.low);
  sorted.slice(1).forEach((r, i) => assert.equal(r.low, sorted[i].high + 1));
});

test('collects pages, resumes, and finds repositories by word', async () => {
  const db = await openIndex(':memory:');
  let calls = 0;
  const node = (i) => ({ nameWithOwner: `o/r${i}`, description: i === 3 ? 'A puzzle platformer' : 'Other', stargazerCount: 2000 + i, pushedAt: '2026-01-01T00:00:00Z', primaryLanguage: null, licenseInfo: null, repositoryTopics: { nodes: [{ topic: { name: 'game' } }] } });
  const graphql = async (q) => {
    calls++;
    const many = /stars:1959\.\.|stars:19|stars:2\d\d\d|stars:1[4-9]\d\d\.\./.test(q);
    if (q.includes('repositoryCount')) return { search: { repositoryCount: many ? 5 : 0 } };
    return q.includes('after:') ? { search: { pageInfo: { hasNextPage: false }, nodes: [node(3), node(4)] } } : { search: { pageInfo: { hasNextPage: true, endCursor: 'c' }, nodes: [node(0), node(1), node(2)] } };
  };
  const options = { graphql, minStars: 1000, readmes: 0, log: () => {}, path: join(tmpdir(), 'x') };
  await collect(db, options);
  assert.equal(indexInfo(db, ':memory:').repos, 5);
  const before = calls;
  await collect(db, options);
  assert.equal(calls, before, 'a finished collection asks GitHub nothing');
  const { rows, meaning } = await similar(db, 'puzzle platformers', off);
  assert.equal(meaning, false);
  assert.equal(rows[0].name, 'o/r3');
});

test('finds by meaning when no word matches, and refreshes changed text', async () => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/planck', 5000, 'Rigid body engine'), row('b/chart', 9000, 'Plot data')]);
  const vec = (i) => pack(Array.from({ length: DIMS }, (_, j) => (j === i ? 1 : 0)));
  const set = db.prepare('UPDATE repos SET vec = ? WHERE name = ?');
  set.run(new Uint8Array(vec(0).buffer), 'a/planck');
  set.run(new Uint8Array(vec(1).buffer), 'b/chart');
  const { rows, meaning } = await similar(db, 'simulate falling crates', { embedder: async () => [vec(0)] });
  assert.equal(meaning, true);
  assert.equal(rows[0].name, 'a/planck');
  saveRepos(db, [row('a/planck', 6000, 'Rigid body engine'), row('b/chart', 9000, 'Draw charts')]);
  assert.deepEqual(db.prepare('SELECT name, vec IS NULL gone FROM repos ORDER BY name').all().map((r) => [r.name, r.gone]), [['a/planck', 0], ['b/chart', 1]]);
  assert.equal((await similar(db, 'charts', off)).rows[0].name, 'b/chart');
});

test('search text cannot break the query, and excerpts are clean', async () => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/b', 1, 'C++ "quoted" NEAR(')]);
  for (const q of ['"', 'NEAR(a b)', "'; DROP TABLE repos", 'c++ OR *', '']) assert.ok(Array.isArray((await similar(db, q, off)).rows), q);
  assert.equal(ftsQuery('I wanna make a 2D puzzle game like LIMBO'), '"2d" OR "puzzle" OR "game" OR "limbo"');
  assert.equal(excerpt('# Title\n[![b](x)](y) See [docs](z).\n```js\ncode\n```\n| a | b |\nReal text https://x.y'), 'Title See docs. Real text');
});

test('several phrasings of one need are searched together', async () => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/jelly', 2000, 'Free software media system'), row('b/tv', 2000, 'TV remote'), row('c/other', 2000, 'Spreadsheet')]);
  assert.equal((await similar(db, 'watch films on the tv', off)).rows[0].name, 'b/tv');
  const { rows } = await similar(db, 'watch films on the tv | media system | free media software', off);
  assert.deepEqual(rows.map((r) => r.name), ['a/jelly', 'b/tv']);
  let asked;
  saveRepos(db, []);
  db.prepare('UPDATE repos SET vec = ?').run(new Uint8Array(DIMS));
  await similar(db, ' one | two || one ', { embedder: async (t) => { asked = t; return t.map(() => new Int8Array(DIMS)); } });
  assert.deepEqual(asked, ['one', 'two']);
});

test('fame breaks ties but does not beat a real match', async () => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/small', 1000, 'Offline recipe manager'), row('b/big', 9000, 'Offline recipe manager'), row('c/giant', 450_000, 'Learn to code, with one recipe')]);
  assert.deepEqual((await similar(db, 'offline recipe manager', off)).rows.map((r) => r.name).slice(0, 1), ['b/big']);
  saveRepos(db, [row('d/plain', 1000, 'Sheet music viewer'), row('e/huge', 450_000, 'Everything about computers')]);
  assert.deepEqual((await similar(db, 'sheet music', off)).rows.map((r) => r.name), ['d/plain']);
});

test('without Ollama, learns from the index what a word means', async () => {
  const db = await openIndex(':memory:');
  // "film" and "movie" never appear together, but both are used by entries of the same kind.
  const kinds = [['film', 'movie', 'player'], ['budget', 'money', 'tracker'], ['puzzle', 'jump', 'level']];
  const rows = [];
  for (let i = 0; i < 90; i++) { const k = i % 3; rows.push(row(`o/r${i}`, 2000, `${kinds[k][i % 2]} ${kinds[k][2]} ${i}`)); }
  rows.push(row('o/target', 2000, 'Cinema at home'));
  saveRepos(db, rows);
  const set = db.prepare('UPDATE repos SET vec = ? WHERE name = ?');
  rows.forEach((r, i) => set.run(new Uint8Array(pack(Array.from({ length: DIMS }, (_, j) => (j === (r.name === 'o/target' ? 0 : i % 3) ? 1 : ((i * 7 + j * 13) % 10) / 60))).buffer), r.name));
  const { rows: found, meaning, learned } = await similar(db, 'film', { ...off, least: 50, limit: 91 });
  assert.equal(meaning, false);
  assert.equal(learned, true);
  const place = (n) => found.findIndex((r) => r.name === n);
  assert.ok(place('o/r3') < 45 && place('o/target') < 45, 'entries of the same kind come first, also without the word');
  assert.ok(place('o/r1') > 30, 'entries of another kind come later');
  assert.equal((await similar(db, 'film', off)).learned, false, 'too few entries to learn from');
});

test('a repository without meaning data can still be found by its words', async () => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/new', 1000, 'Tide tables'), row('b/x', 1000, 'Plot data'), row('c/y', 1000, 'Parse text')]);
  const vec = (i) => new Uint8Array(pack(Array.from({ length: DIMS }, (_, j) => (j === i ? 1 : 0.5))).buffer);
  db.prepare("UPDATE repos SET vec = ? WHERE name = 'b/x'").run(vec(0));
  db.prepare("UPDATE repos SET vec = ? WHERE name = 'c/y'").run(vec(1));
  const { rows, meaning } = await similar(db, 'tide tables', { embedder: async () => [pack(Array(DIMS).fill(1))] });
  assert.equal(meaning, true);
  assert.equal(rows[0].name, 'a/new');
});

const ready = async (dir) => {
  const db = await openIndex(':memory:');
  saveRepos(db, [row('a/notes', 2000, 'Local-first notes', 'markdown sync'), row('b/player', 900, 'Café media player')]);
  db.prepare('UPDATE repos SET vec = ?, readme = ?').run(new Uint8Array(DIMS).fill(7), 'Long prose by its author');
  db.prepare("INSERT INTO done VALUES ('x', '2026-12-31')").run();
  const file = join(dir, 'repos.jsonl.gz');
  assert.equal(exportRepos(db, file), 2);
  return { db, file };
};

test('a ready-made file keeps everything but README text, and a broken one leaves the old index alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studythenbuild-'));
  const { db, file } = await ready(dir);
  assert.doesNotMatch(gunzipSync(readFileSync(file)).toString(), /Long prose/);
  const path = join(dir, 'repos.db');
  await importRepos(readFileSync(file), path);
  await assert.rejects(importRepos(gzipSync('{"format":9}'), path), /does not know/);
  const copy = await openIndex(path);
  const all = (d) => d.prepare('SELECT name, stars, language, license, pushed, description, topics, hex(vec) v FROM repos').all().map((r) => ({ ...r }));
  assert.deepEqual(all(copy), all(db));
  assert.equal(indexInfo(copy).at, '2026-12-31');
  copy.close();
});

test('similar downloads the index once, and says what to do when it cannot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studythenbuild-'));
  const { file } = await ready(dir);
  const run = (path, body) => {
    const mock = join(dir, 'mock.mjs');
    writeFileSync(mock, `import { readFileSync } from 'node:fs'; globalThis.fetch = async (u) => { if (!String(u).includes('releases/download/skills-index/repos.jsonl.gz')) throw new Error('offline'); return ${body}; };`);
    return spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, fileURLToPath(new URL('../skills/search/scripts/scout.mjs', import.meta.url)), 'similar', 'notes'], { encoding: 'utf8', env: { ...process.env, STUDYTHENBUILD_INDEX: path, STUDYTHENBUILD_OLLAMA: 'off' } });
  };
  const good = `new Response(readFileSync(${JSON.stringify(file)}))`;
  const missing = "new Response('', { status: 404 })";
  const failed = run(join(dir, 'none.db'), missing);
  assert.equal(failed.status, 2);
  assert.match(failed.stderr, /HTTP 404.*projects/);
  const path = join(dir, 'new.db');
  const first = run(path, good);
  assert.match(first.stderr, /Downloading/);
  assert.match(first.stdout, /a\/notes/);
  const again = run(path, missing);
  assert.equal(again.stderr, '');
  assert.match(again.stdout, /a\/notes/);
});

const node = (name, stars, description) => ({ nameWithOwner: name, description, stargazerCount: stars, pushedAt: '2026-01-01T00:00:00Z', primaryLanguage: null, licenseInfo: null, repositoryTopics: { nodes: [] } });
const search = (nodes) => async (q) => ({ search: /repositoryCount/.test(q) ? { repositoryCount: q.includes('stars:>=16000') ? nodes.length : 0 } : { pageInfo: { hasNextPage: false }, nodes } });

test('an update keeps meaning data for unchanged text, drops what is gone, and refuses a bad answer', async () => {
  const db = await openIndex(':memory:');
  const names = ['a/a', 'a/b', 'a/c', 'a/d', 'a/e', 'a/gone'];
  saveRepos(db, names.map((n) => ({ ...row(n, 20_000, 'Same text'), language: null, license: null })));
  db.prepare('UPDATE repos SET vec = ?').run(new Uint8Array(DIMS));
  const options = { minStars: 16_000, log: () => {}, path: ':memory:' };
  await assert.rejects(refreshRepos(db, { ...options, graphql: search([node('a/a', 30_000, 'Same text')]) }), /something is wrong/);
  assert.equal(db.prepare('SELECT count(*) c FROM repos').get().c, 6);
  db.exec('DELETE FROM done');
  await refreshRepos(db, { ...options, graphql: search(names.slice(0, 5).map((n) => node(n, 30_000, n === 'a/b' ? 'New text' : 'Same text'))) });
  assert.deepEqual(db.prepare('SELECT name, stars, vec IS NULL redo FROM repos ORDER BY name').all().map((r) => `${r.name} ${r.stars} ${r.redo}`), ['a/a 30000 0', 'a/b 30000 1', 'a/c 30000 0', 'a/d 30000 0', 'a/e 30000 0']);
  assert.equal((await similar(db, 'gone', off)).rows.length, 0);
});

test('only an old ready-made index counts as outdated', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'studythenbuild-')), 'x.db');
  assert.equal(await outdated(path, openIndex), null);
  const db = await openIndex(path);
  db.exec("INSERT INTO done VALUES ('ready-made', '2020-01-01')");
  assert.equal(await outdated(path, openIndex), '2020-01-01');
  db.exec("INSERT INTO done VALUES ('>=500', '2020-01-02')");
  assert.equal(await outdated(path, openIndex), null);
  db.exec("DELETE FROM done; INSERT INTO done VALUES ('ready-made', date('now'))");
  assert.equal(await outdated(path, openIndex), null);
  db.close();
});

test('similar replaces an old ready-made index with a newer one, and still answers when it cannot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studythenbuild-'));
  const { file } = await ready(dir);
  const path = join(dir, 'old.db');
  const old = await openIndex(path);
  saveRepos(old, [row('old/notes', 3000, 'Old notes')]);
  old.exec("INSERT INTO done VALUES ('ready-made', '2020-01-01')");
  old.close();
  const run = (body) => {
    const mock = join(dir, 'mock2.mjs');
    writeFileSync(mock, `import { readFileSync } from 'node:fs'; globalThis.fetch = async (u, o) => { if (!String(u).includes('releases/download')) throw new Error('offline'); ${body} };`);
    return spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, fileURLToPath(new URL('../skills/search/scripts/scout.mjs', import.meta.url)), 'similar', 'notes'], { encoding: 'utf8', env: { ...process.env, STUDYTHENBUILD_INDEX: path, STUDYTHENBUILD_OLLAMA: 'off' } });
  };
  assert.match(run("throw new Error('offline')").stdout, /old\/notes/);
  assert.match(run("return new Response('', { headers: { 'last-modified': 'Wed, 01 Jan 2020 00:00:00 GMT' } })").stdout, /old\/notes/);
  const r = run(`return new Response(o.method === 'HEAD' ? '' : readFileSync(${JSON.stringify(file)}), { headers: { 'last-modified': new Date().toUTCString() } })`);
  assert.match(r.stderr, /this month/);
  assert.match(r.stdout, /a\/notes/);
  assert.doesNotMatch(r.stdout, /old\/notes/);
});
