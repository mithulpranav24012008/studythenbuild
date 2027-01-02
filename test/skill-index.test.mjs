import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { DIMS, pack } from '../skills/search/scripts/repos.mjs';
import { cleanText, collectSkills, dropCopies, exportSkills, findSkills, importSkills, openSkills, readSitemap, refreshSkills, skillsIn, skillsInfo } from '../skills/search/scripts/skills.mjs';

const off = { embedder: async () => { throw new Error('off'); } };
const add = (db, name, description, stars = 10, place = null) => db.prepare('INSERT INTO skills (name, stars, place, license, description) VALUES (?, ?, ?, ?, ?)').run(name, stars, place, 'MIT', description);
const temp = () => mkdtempSync(join(tmpdir(), 'skills-'));

test('mirror folders count once, and test fixtures not at all', () => {
  assert.deepEqual(skillsIn(['.claude/skills/a/SKILL.md', 'skills/a/SKILL.md', 'tests/b/SKILL.md', 'SKILL.md', 'x/README.md']), [{ name: '', dir: '' }, { name: 'a', dir: 'skills/a' }]);
});

test('hidden characters and line breaks are removed from descriptions', () => {
  assert.equal(cleanText('Use\u200b this\n\u202eskill\u{E0041}'), 'Use this skill');
});

test('the sitemap gives repositories, most popular first, and places', async () => {
  const page = (...paths) => paths.map((p) => `<loc>https://www.skills.sh/${p}</loc>`).join('');
  const { repos, places } = await readSitemap(async (u) => (u.endsWith('/sitemap.xml') ? page('sitemap-owners.xml', 'sitemap-skills-1.xml', 'sitemap-misc.xml') : u.includes('owners') ? page('o', 'o/last', 'O/First') : u.includes('skills') ? page('O/First/a', 'o/first/b') : assert.fail(u)));
  assert.deepEqual(repos, ['o/first', 'o/last']);
  assert.equal(places.get('o/first/b'), 2);
});

test('collects from GitHub, skips what is unusable, and resumes', async () => {
  const db = await openSkills(':memory:');
  let calls = 0;
  const md = (d) => `---\nname: x\ndescription: ${d}\n---\nBody`;
  const options = {
    repos: ['o/one', 'o/old', 'bad"name/x'], places: new Map([['o/one/phaser', 7]]), log: () => {}, path: ':memory:',
    tree: async () => { calls++; return ['skills/phaser/SKILL.md', 'skills/empty/SKILL.md']; },
    graphql: async () => ({ r0: { nameWithOwner: 'O/One', stargazerCount: 5, isArchived: false, licenseInfo: { spdxId: 'MIT' }, f0: { text: 'no front matter' }, f1: { text: md('Phaser games') } }, r1: { nameWithOwner: 'o/old', stargazerCount: 5, isArchived: true, licenseInfo: null, f0: { text: md('x') }, f1: { text: md('y') } } }),
  };
  await collectSkills(db, options);
  assert.deepEqual(db.prepare('SELECT name, place, license, description FROM skills').all().map((r) => ({ ...r })), [{ name: 'O/One/phaser', place: 7, license: 'MIT', description: 'Phaser games' }]);
  await collectSkills(db, options);
  assert.equal(calls, 2, 'finished repositories are not read again');
});

test('a copied skill is kept once, from its most used source', async () => {
  const db = await openSkills(':memory:');
  add(db, 'copy/x/react', 'React rules', 90_000);
  add(db, 'home/x/react', 'React rules', 10, 3);
  add(db, 'other/x/react', 'Different React rules');
  assert.equal(dropCopies(db), 1);
  assert.deepEqual(db.prepare('SELECT name FROM skills ORDER BY name').all().map((r) => r.name), ['home/x/react', 'other/x/react']);
  assert.equal((await findSkills(db, 'react', off)).rows.length, 2);
});

test('a skill named after the technology comes before a famous one that mentions it', async () => {
  const db = await openSkills(':memory:');
  add(db, 'big/x/webgames', 'Games with Phaser and others', 400_000, 1);
  add(db, 'small/x/phaser-4', 'Make 2D games', 3);
  add(db, 'z/x/other', 'Spreadsheets');
  const { rows, named, meaning } = await findSkills(db, 'phaser', off);
  assert.deepEqual(rows.map((r) => [r.name, r.tier]), [['small/x/phaser-4', 2], ['big/x/webgames', 1]]);
  assert.equal(named, 1);
  assert.equal(meaning, false);
});

test('finds a skill by meaning, and does not call it certain', async () => {
  const db = await openSkills(':memory:');
  add(db, 'a/x/indexeddb', 'Browser database');
  add(db, 'b/x/pdf', 'Read PDF files');
  const vec = (i) => pack(Array.from({ length: DIMS }, (_, j) => (j === i ? 1 : 0)));
  db.prepare("UPDATE skills SET vec = ? WHERE name LIKE 'a/%'").run(new Uint8Array(vec(0).buffer));
  db.prepare("UPDATE skills SET vec = ? WHERE name LIKE 'b/%'").run(new Uint8Array(vec(1).buffer));
  const { rows, named } = await findSkills(db, 'offline storage', { embedder: async () => [vec(0)] });
  assert.equal(rows[0].name, 'a/x/indexeddb');
  assert.equal(named, 0);
});

test('a ready-made file round-trips, and a broken one leaves the old index alone', async () => {
  const dir = temp();
  const file = join(dir, 'skills.jsonl.gz');
  const path = join(dir, 'skills.db');
  const db = await openSkills(':memory:');
  add(db, 'a/b/c', 'Café 飞书', 12, 4);
  db.prepare('UPDATE skills SET vec = ?').run(new Uint8Array(DIMS).fill(200));
  db.prepare("INSERT INTO done VALUES ('a/b', '2026-12-31')").run();
  assert.equal(exportSkills(db, file), 1);
  await importSkills(readFileSync(file), path);
  await assert.rejects(importSkills(gzipSync('{"format":9}'), path), /does not know/);
  await assert.rejects(importSkills(gzipSync(`${JSON.stringify({ format: 1, dims: DIMS, at: '2026-12-31' })}\nbroken`), path));
  const copy = await openSkills(path);
  const all = (d) => d.prepare('SELECT name, stars, place, license, description, hex(vec) v FROM skills').all().map((r) => ({ ...r }));
  assert.deepEqual(all(copy), all(db));
  assert.equal(skillsInfo(copy).at, '2026-12-31');
  copy.close();
});

test('the skills command uses the index first and goes online only for gaps', async () => {
  const path = join(temp(), 'skills.db');
  const db = await openSkills(path);
  add(db, 'a/b/vite', 'Vite builds'); add(db, 'c/d/vite', 'More on Vite');
  db.prepare("INSERT INTO done VALUES ('x', date('now'))").run();
  db.close();
  const here = (p) => fileURLToPath(new URL(p, import.meta.url));
  const run = (...args) => spawnSync(process.execPath, ['--import', new URL('./mock-skills.mjs', import.meta.url).href, here('../skills/search/scripts/scout.mjs'), 'skills', ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'test', STUDYTHENBUILD_SKILLS: path, STUDYTHENBUILD_OLLAMA: 'off', OLLAMA_HOST: 'http://127.0.0.1:9' } });
  const r = run('vite', 'zod');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Searched 2 skills in the local index/);
  assert.match(r.stdout, /## vite\n(a\/b|c\/d)\/vite/);
  assert.doesNotMatch(r.stdout, /online: o\/r\/vite/);
  assert.match(r.stdout, /## zod\nonline: o\/r\/zod/);
  assert.match(run('--live', 'vite').stdout, /online: o\/r\/vite/);
});

test('an update reads only what changed, and drops skills and repositories that are gone', async () => {
  const db = await openSkills(':memory:');
  for (const n of ['o/same/a', 'o/same/b', 'o/same/c', 'o/same/d', 'o/same/e', 'o/new/keep', 'o/new/dropped', 'o/broken/x', 'o/gone/x']) add(db, n, `About ${n}`);
  db.exec("INSERT INTO done VALUES ('ready-made', '2026-12-01')");
  db.prepare('UPDATE skills SET vec = ?').run(new Uint8Array(DIMS));
  const pushed = { 'o/same': '2026-11-01T00:00:00Z', 'o/new': '2026-12-20T00:00:00Z', 'o/broken': '2026-12-20T00:00:00Z' };
  const read = [];
  await refreshSkills(db, {
    repos: ['O/Same', 'o/new'], places: new Map([['o/same/a', 3]]), log: () => {}, path: ':memory:',
    tree: async (r) => { read.push(r); if (r === 'o/broken') throw new Error('timeout'); return ['skills/keep/SKILL.md', 'skills/extra/SKILL.md']; },
    graphql: async (q) => Object.fromEntries([...q.matchAll(/(r\d+): repository\(owner: "(.+?)", name: "(.+?)"\)/g)].map(([, k, o, n]) => [k, pushed[`${o}/${n}`] ? {
      nameWithOwner: `${o}/${n}`, pushedAt: pushed[`${o}/${n}`], stargazerCount: 99, isArchived: false, licenseInfo: null,
      f0: { text: '---\ndescription: Brand new\n---' }, f1: { text: '---\ndescription: About o/new/keep\n---' },
    } : null])),
  });
  assert.deepEqual(read.sort(), ['o/broken', 'o/new']);
  const rows = db.prepare('SELECT name, stars, place, vec IS NULL redo FROM skills ORDER BY name').all().map((r) => `${r.name} ${r.stars} ${r.place} ${r.redo}`);
  assert.deepEqual(rows, ['o/broken/x 10 null 0', 'o/new/extra 99 null 1', 'o/new/keep 99 null 0', 'o/same/a 99 3 0', 'o/same/b 99 null 0', 'o/same/c 99 null 0', 'o/same/d 99 null 0', 'o/same/e 99 null 0']);
});
