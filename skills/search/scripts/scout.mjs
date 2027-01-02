#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { asarPaths, audit, detectFromPaths, detectShipped, detectWeb, frontmatter, isAbout, laterScripts, matchTags, namedTech, nodePackages, parseItchFeed, parseManifest, parseSkillId, pickManifests, plainText, rankProjects, safeRelative, skillDirs, unescapeHtml } from './lib.mjs';
import { addVectors, collect, exportRepos, importRepos, indexInfo, indexPath, openIndex, outdated, readyMade, refreshRepos, similar, withOllama } from './repos.mjs';
import { VERSION, check, closest, tooOld, updateNotice } from './setup.mjs';
import { collectSkills, dropCopies, exportSkills, findSkills, haveSkills, importSkills, openSkills, readSitemap, refreshSkills, skillText, skillsInfo, skillsPath } from './skills.mjs';

const HELP = `scout - find similar products and projects, their stack, and skills for that stack

  scout.mjs check                                  what works here, what is missing and how to fix it
  scout.mjs products "<query>" ["<query>" ...]     apps and launches: App Store, Flathub, Show HN
  scout.mjs games [--tag T ...] ["<query>" ...]    free and paid games: Steam, itch.io, App Store
  scout.mjs packages "<query>" ["<query>" ...]     libraries and tools: npm, crates.io
  scout.mjs installed "<word>" [...]               matching apps on this computer (--games for all games)
  scout.mjs shipped <app folder> [...]             frameworks and libraries marked in its files
  scout.mjs web <url> [...]                        frameworks and libraries named in a site's scripts
  scout.mjs projects "<query>" ["<query>" ...]     similar GitHub projects
  scout.mjs similar "<wish> | <phrasing> | ..." [...]  popular repositories that match by meaning (local index)
  scout.mjs index [--skills]                       download the latest repository (or skill) index
  scout.mjs index --rebuild [--skills]             collect it yourself instead; safe to stop and rerun
  scout.mjs index --update [--skills] --export F   write an updated copy of the published index to F
  scout.mjs stack <owner/repo> [...]               technologies a project uses
  scout.mjs skills "<technology>" [...]            skills for each technology: local index first, then online
  scout.mjs inspect <owner/repo/skill> [...]       read and check a skill, installs nothing
  scout.mjs install <owner/repo/skill@sha> [...]   install the exact version inspected

  --limit N          results (stores 8 each, projects 12 total, skills 5 per term)
  --tag T            games: store tag, repeatable ("FPS", "Parkour"); all must match
  --min-stars N      index --rebuild: collect repositories with at least N stars (default 1000)
  --readmes N        index --rebuild: add README excerpts for those with at least N stars
  --live             skills: also search online for every term
  --full             inspect: print the whole SKILL.md
  --dir PATH         install: skills folder (default ./.claude/skills)
  --global           install: use ~/.claude/skills
  --accept-risk      install: allow a skill with high-risk findings
  --version          print the version

"scout.mjs help <command>" shows one command with an example.`;

const EXAMPLES = {
  check: '', products: '"habit tracker" "daily planner"', games: '--tag FPS --tag Parkour "wall running"', packages: '"markdown parser"', installed: '"notion"', shipped: '"/Applications/Some App.app"',
  web: 'https://example.com', projects: '"habit tracker"', similar: '"track my habits | open source habit tracker with streaks | daily routine app"', index: '--skills', stack: 'iSoron/uhabits',
  skills: '"react" "indexeddb"', inspect: 'vercel-labs/agent-skills/react-best-practices', install: 'vercel-labs/agent-skills/react-best-practices@<the commit that inspect printed>',
};
const COMMANDS = Object.keys(EXAMPLES);
// The lines of the help that belong to one command, and an example.
const helpFor = (cmd) => `${HELP.split('\n').filter((l) => l.startsWith(`  scout.mjs ${cmd} `)).join('\n')}\n\nExample: scout.mjs ${cmd}${EXAMPLES[cmd] && ` ${EXAMPLES[cmd]}`}`;
const unknown = (word) => { const near = closest(word, COMMANDS); return `There is no command "${word}".${near ? ` Did you mean "${near}"?\n\n${helpFor(near)}` : ` The commands are: ${COMMANDS.join(', ')}.`}`; };

let token;
function ghToken() {
  if (token !== undefined) return token;
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  if (!token) try { token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* unauthenticated works, with lower limits */ }
  return token;
}

// Seconds a site asks us to wait, or 0 if it is not limiting us or the wait is too long to sit out.
function pauseFor(res) {
  const limited = res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
  if (!limited) return 0;
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  const seconds = Number(res.headers.get('retry-after')) || (reset ? Math.ceil(reset - Date.now() / 1000) + 1 : 0);
  return seconds > 0 && seconds <= 65 ? seconds : 0;
}
const announced = new Set();

// At most 12 requests at once; dropped connections and server errors get two retries, and a short
// rate limit is waited out once.
let active = 0;
const waiting = [];
async function request(url, headers, body) {
  if (active >= 12) await new Promise((r) => waiting.push(r)); else active++;
  try {
    let paused = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(url, { headers, ...(body && { method: 'POST', body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000) });
        const pause = paused ? 0 : pauseFor(res);
        if (pause) {
          const { host } = new URL(url);
          if (!announced.has(host)) { announced.add(host); console.error(`${host} allows only so many requests a minute; waiting ${pause}s`); }
          paused = true;
          await new Promise((r) => setTimeout(r, pause * 1000));
          continue;
        }
        if (res.status < 500 || attempt === 2) return res;
      } catch (e) {
        if (attempt === 2) throw new Error(`could not reach ${new URL(url).host}: ${e.cause?.code ?? e.message}`);
      }
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    }
  } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}

async function get(url, { auth = false, json = true, body } = {}) {
  const headers = { 'user-agent': 'studythenbuild' };
  if (auth && ghToken()) headers.authorization = `Bearer ${ghToken()}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await request(url, headers, body);
  if (!res.ok) {
    const limited = res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
    throw new Error(limited ? `rate limited by ${new URL(url).host}; wait a minute${url.startsWith('https://api.github.com') ? ', or run "gh auth login"' : ''}` : `HTTP ${res.status} from ${url}`);
  }
  return json ? res.json() : Buffer.from(await res.arrayBuffer());
}
const gh = (path) => get(`https://api.github.com/${path}`, { auth: true });
const raw = (repo, sha, path) => get(`https://raw.githubusercontent.com/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`, { json: false });

// Report each failure next to its input, so an outage never looks like "no results".
let failures = 0;
async function each(inputs, fn) {
  return Promise.all(inputs.map(async (input) => {
    try { return { input, value: await fn(input) }; } catch (e) { failures++; return { input, error: e.message }; }
  }));
}
const clip = (s, n) => { const t = (s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const licenseOf = (r) => (r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? r.license.spdx_id : r.license ? 'custom license' : 'NO LICENSE');

// Digital stores. Uses only public catalogue pages; never signs in, downloads or buys.
async function steam(tags, queries, limit) {
  const ids = new Map();
  const add = (id, why) => ids.set(id, [...(ids.get(id) ?? []), why]);
  if (tags.length) {
    const { found, missing } = matchTags(tags, await get('https://store.steampowered.com/tagdata/populartags/english'));
    for (const m of missing) console.log(`- Steam has no tag "${m.tag}", so it was ignored${m.near.length ? `; similar: ${m.near.join(', ')}` : ''}`);
    if (found.length) {
      const { items } = await get(`https://store.steampowered.com/search/results/?json=1&category1=998&l=english&cc=US&tags=${found.map((t) => t.tagid).join(',')}`);
      for (const i of items) { const id = i.logo?.match(/\/apps\/(\d+)\//)?.[1]; if (id) add(id, `tags ${found.map((t) => t.name).join(' + ')}`); }
    }
  }
  for (const r of await each(queries, async (q) => (await get(`https://store.steampowered.com/api/storesearch/?l=english&cc=US&term=${encodeURIComponent(q)}`)).items)) {
    if (r.error) console.log(`! Steam "${r.input}" failed: ${r.error}`);
    else for (const i of r.value.slice(0, limit)) add(String(i.id), `name "${r.input}"`);
  }
  // Take turns between reasons so tag matches do not crowd out name matches.
  const groups = Map.groupBy([...ids], ([, why]) => why[0]);
  const picked = [];
  for (let i = 0; picked.length < limit && [...groups.values()].some((g) => g[i]); i++) for (const g of groups.values()) if (g[i] && picked.length < limit) picked.push(g[i]);
  const details = await each(picked, async ([id]) => {
    const d = (await get(`https://store.steampowered.com/api/appdetails?l=english&cc=US&appids=${id}`))[id];
    if (!d?.success) throw new Error('no public store page');
    return d.data;
  });
  return details.map(({ input: [id, why], value: g, error }) => {
    const url = `https://store.steampowered.com/app/${id}/`;
    if (error) return { name: `app ${id}`, url, error };
    const tech = namedTech(`${g.legal_notice ?? ''} ${g.detailed_description ?? ''} ${g.drm_notice ?? ''}`.replace(/<[^>]+>/g, ' '));
    return {
      name: g.name, url, price: g.is_free ? 'free' : g.price_overview?.final_formatted ?? 'not on sale',
      platforms: Object.entries(g.platforms).filter(([, v]) => v).map(([k]) => (k === 'mac' ? 'macOS' : k)),
      summary: unescapeHtml(g.short_description ?? ''), why: why.join(' | '),
      extra: [`by ${g.developers?.join(', ') ?? '?'}`, g.release_date?.date, g.recommendations ? `${g.recommendations.total} recommendations` : '', tech.length ? `store page names: ${tech.join(', ')}` : ''],
    };
  });
}

async function itch(tags, limit) {
  const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const feed = await get(`https://itch.io/games/${tags.map((t) => `tag-${slug(t)}`).join('/')}.xml`, { json: false });
  return parseItchFeed(feed.toString('utf8')).slice(0, limit).map((g) => ({ ...g, price: /^\$?0(\.0+)?$/.test(g.price) ? 'free' : g.price }));
}

// One request per query, merged in turn so that no query crowds out the others.
async function merged(store, queries, limit, key, fetchOne) {
  const rows = await each(queries, fetchOne);
  const seen = new Map();
  for (const r of rows) if (r.error) console.log(`! ${store} "${r.input}" failed: ${r.error}`);
  const ok = rows.filter((r) => r.value);
  if (!ok.length) throw new Error('every query failed');
  for (let i = 0; i < limit; i++) for (const r of ok) if (r.value[i] && !seen.has(r.value[i][key])) seen.set(r.value[i][key], r.value[i]);
  return [...seen.values()].slice(0, limit);
}

async function appStore(queries, limit, { mac = false, games = false } = {}) {
  const rows = await merged('App Store', queries, limit, 'trackId', async (q) => {
    const { results } = await get(`https://itunes.apple.com/search?entity=${mac ? 'macSoftware' : 'software'}&country=US&limit=${limit}&term=${encodeURIComponent(q)}`);
    return games ? results.filter((g) => g.genres?.includes('Games')) : results;
  });
  return rows.map((g) => ({ name: g.trackName, url: g.trackViewUrl.split('?')[0], price: g.price ? g.formattedPrice : 'free', platforms: [mac ? 'macOS' : 'iOS'], summary: g.description, extra: [`by ${g.artistName}`, g.primaryGenreName, `${g.userRatingCount ?? 0} ratings`] }));
}

async function flathub(queries, limit) {
  const rows = await merged('Flathub', queries, limit, 'app_id', async (query) => (await get('https://flathub.org/api/v2/search', { body: { query } })).hits);
  return rows.map((a) => ({ name: a.name, url: `https://flathub.org/apps/${a.app_id}`, price: a.is_free_license ? 'open source' : 'proprietary', platforms: ['linux'], summary: a.summary, extra: [a.is_free_license && a.project_license, `${a.installs_last_month ?? 0} installs last month`] }));
}

async function showHn(queries, limit) {
  const rows = await merged('Show HN', queries, limit, 'objectID', async (q) => (await get(`https://hn.algolia.com/api/v1/search?tags=show_hn&hitsPerPage=${limit}&query=${encodeURIComponent(q)}`)).hits);
  return rows.map((h) => ({ name: h.title.replace(/^Show HN:\s*/i, ''), url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, price: '', platforms: [], extra: [`${h.points} points`, h.created_at.slice(0, 10), `discussion: https://news.ycombinator.com/item?id=${h.objectID}`] }));
}

async function npm(queries, limit) {
  const rows = await merged('npm', queries, limit, 'name', async (q) => (await get(`https://registry.npmjs.org/-/v1/search?size=${limit}&text=${encodeURIComponent(q)}`)).objects.map((o) => ({ ...o.package, monthly: o.downloads?.monthly })));
  return rows.map((p) => ({ name: p.name, url: `https://www.npmjs.com/package/${p.name}`, price: p.license ?? 'license not listed', platforms: [], summary: p.description, extra: [`${p.monthly ?? '?'} downloads a month`, `released ${p.date?.slice(0, 10)}`, p.links?.repository?.replace(/^git\+|\.git$/g, '')] }));
}

async function crates(queries, limit) {
  const rows = await merged('crates.io', queries, limit, 'name', async (q) => (await get(`https://crates.io/api/v1/crates?per_page=${limit}&q=${encodeURIComponent(q)}`)).crates);
  return rows.map((c) => ({ name: c.name, url: `https://crates.io/crates/${c.name}`, price: '', platforms: [], summary: c.description, extra: [`${c.downloads} downloads`, `updated ${c.updated_at.slice(0, 10)}`, c.repository] }));
}

async function showStores(stores) {
  for (const { input: [store], value, error } of await each(stores.filter(Boolean), ([, run]) => run())) {
    console.log(`\n## ${store}`);
    if (error) { console.log(`! failed: ${error}`); continue; }
    if (!value.length) console.log('- nothing matched; use fewer or broader words');
    for (const g of value) {
      if (g.error) { console.log(`! ${g.url}: ${g.error}`); continue; }
      console.log([g.name, g.price, g.platforms.join('/'), g.url].filter(Boolean).join('  '));
      if (g.summary) console.log(`  ${clip(g.summary, 180)}`);
      const extra = [...(g.extra ?? []), g.why && `matched ${g.why}`].filter(Boolean);
      if (extra.length) console.log(`  ${extra.join('  |  ')}`);
    }
  }
}

async function games(tags, queries, limit = 8) {
  if (!tags.length && !queries.length) throw new Error('"games" needs at least one --tag or query');
  await showStores([['Steam', () => steam(tags, queries, limit)], tags.length && ['itch.io', () => itch(tags, limit)], queries.length && ['App Store', () => appStore(queries, limit, { games: true })]]);
}
const products = (q, limit = 8) => showStores([['App Store (iOS)', () => appStore(q, limit)], ['App Store (Mac)', () => appStore(q, limit, { mac: true })], ['Flathub', () => flathub(q, limit)], ['Show HN', () => showHn(q, limit)]]);
const packages = (q, limit = 8) => showStores([['npm', () => npm(q, limit)], ['crates.io', () => crates(q, limit)]]);

function plist(app, key) {
  try { return execFileSync('plutil', ['-extract', key, 'raw', join(app, 'Contents/Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}
const list = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')); } catch { return []; } };

// Relative paths under root, without following links. Bounded, and says when it stopped early.
function walk(root, max = 40_000) {
  const out = [];
  const todo = [root];
  while (todo.length && out.length < max) {
    const dir = todo.pop();
    for (const e of list(dir)) {
      const full = join(dir, e.name);
      out.push(relative(root, full).split(sep).join('/'));
      if (e.isDirectory()) todo.push(full);
    }
  }
  return { paths: out, partial: todo.length > 0 };
}

// Lists only what was asked for: a full list of someone's apps is private and rarely needed.
function installed(words, games) {
  if (!words.length && !games) throw new Error('"installed" needs a word to look for, or --games');
  const home = homedir();
  const steamDirs = [join(home, 'Library/Application Support/Steam'), join(home, '.steam/steam'), join(home, '.local/share/Steam'), 'C:/Program Files (x86)/Steam'];
  const gameDirs = [...steamDirs.map((d) => join(d, 'steamapps/common')), 'C:/Program Files/Epic Games', 'C:/GOG Games', '/Users/Shared/Epic Games'];
  const appDirs = ['/Applications', join(home, 'Applications'), 'C:/Program Files', 'C:/Program Files (x86)', join(home, 'AppData/Local/Programs'), '/opt', '/var/lib/flatpak/app', '/snap'];
  const found = new Map();
  const hit = (...text) => words.some((w) => text.join(' ').toLowerCase().includes(w.toLowerCase()));
  for (const d of gameDirs) for (const e of list(d)) if (e.isDirectory() && (games || hit(e.name))) found.set(join(d, e.name), 'game');
  for (const d of appDirs) for (const e of list(d)) {
    if (!e.isDirectory()) continue;
    const app = join(d, e.name);
    const kind = e.name.endsWith('.app') ? plist(app, 'LSApplicationCategoryType').replace('public.app-category.', '') : '';
    // iOS games on a Mac keep the real app inside Wrapper/ and have no category of their own.
    const isGame = games && e.name.endsWith('.app') && (/game/i.test(kind) || (existsSync(join(app, 'Wrapper')) && detectShipped(walk(app, 5000).paths).some((m) => /Unity|Unreal|Godot/.test(m.name))));
    if (isGame || hit(e.name, kind)) found.set(app, kind);
  }
  if (!found.size) console.log('Nothing matching in the usual folders. Ask the user if they have it somewhere else.');
  for (const [p, kind] of [...found].sort()) console.log(`${p}${kind ? `  (${kind})` : ''}`);
}

function asarFiles(path) {
  const fd = openSync(path, 'r');
  try {
    const start = Buffer.alloc(16);
    readSync(fd, start, 0, 16, 0);
    const size = start.readUInt32LE(12);
    if (size > 64_000_000) return null;
    const head = Buffer.alloc(16 + size);
    readSync(fd, head, 0, head.length, 0);
    return asarPaths(head);
  } catch { return null; } finally { closeSync(fd); }
}

function shipped(targets) {
  for (const t of targets) {
    console.log(`\n## ${basename(resolve(t))}`);
    if (!existsSync(t) || !statSync(t).isDirectory()) { failures++; console.log(`! not a folder or app: ${t}`); continue; }
    const { paths, partial } = walk(resolve(t));
    const archive = paths.find((p) => /(^|\/)app\.asar$/.test(p));
    const inside = archive ? asarFiles(join(t, archive)) : [];
    const marks = detectShipped([...paths, ...(inside ?? [])]);
    for (const m of marks) console.log(`${m.name}: ${m.path}`);
    const packs = nodePackages([...paths, ...(inside ?? [])]);
    if (packs.length) console.log(`npm packages: ${packs.slice(0, 80).join(', ')}${packs.length > 80 ? ` (+${packs.length - 80})` : ''}`);
    if (inside === null) { failures++; console.log(`! could not read ${archive}`); }
    if (!marks.length) console.log('no known marks in file names; use REA for a closer look');
    console.log(`files looked at: ${paths.length}${partial ? ' (stopped early, list is partial)' : ''}`);
  }
}

async function web(urls, max = 40) {
  const res = await each(urls, async (u) => {
    if (!/^https?:\/\//.test(u)) throw new Error('expected a full http(s) address');
    const html = (await get(u, { json: false })).toString('utf8');
    const links = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']+\.m?js(?:\?[^"']*)?)["']/gi)].map((m) => new URL(unescapeHtml(m[1]), u).href);
    const all = [...new Set(links)];
    const loaded = await each(all.slice(0, max), async (l) => (await get(l, { json: false })).toString('utf8'));
    const direct = loaded.filter((l) => !l.error);
    const later = [...new Set(direct.flatMap((l) => laterScripts(l.value, l.input, u)))].filter((l) => !all.includes(l) && new URL(l).host === new URL(direct[0].input).host);
    // Guessed addresses may not exist, so a miss here is counted instead of treated as a failure.
    const extra = (await Promise.all(later.slice(0, max * 5).map(async (l) => { try { return { input: l, value: (await get(l, { json: false })).toString('utf8') }; } catch { return null; } }))).filter(Boolean);
    loaded.push(...extra);
    return { all, later, extra, loaded, marks: detectWeb([{ path: 'page', text: html }, ...loaded.filter((l) => !l.error).map((l) => ({ path: new URL(l.input).pathname, text: l.value }))]) };
  });
  for (const { input, value: v, error } of res) {
    console.log(`\n## ${input}`);
    if (error) { console.log(`! failed: ${error}`); continue; }
    for (const m of v.marks) console.log(`${m.name}: ${m.path}`);
    for (const l of v.loaded) if (l.error) console.log(`! ${l.input}: ${l.error}`);
    if (!v.marks.length) console.log('no known marks; the site may load its code later or inside a frame, so use REA');
    console.log(`scripts read: ${v.loaded.filter((l) => !l.error).length} (${v.all.length} on the page, ${v.extra.length} of ${v.later.length} named for later loading)`);
  }
}

async function projects(queries, limit = 12) {
  const res = await each(queries, async (q) => (await gh(`search/repositories?per_page=20&q=${encodeURIComponent(q)}`)).items);
  for (const r of res) if (r.error) console.log(`! "${r.input}" failed: ${r.error}`); else if (!r.value.length) console.log(`- "${r.input}" matched nothing; try fewer words`);
  const ranked = rankProjects(res.filter((r) => r.value).map((r) => ({ query: r.input, items: r.value })));
  for (const { repo: r, queries: q } of ranked.slice(0, limit)) {
    console.log(`\n${r.full_name}  ${r.stargazers_count} stars  ${r.language ?? '?'}  ${licenseOf(r)}  pushed ${r.pushed_at.slice(0, 10)}${r.archived ? '  ARCHIVED' : ''}`);
    console.log(`  ${clip(r.description, 180) || '(no description)'}`);
    if (r.topics?.length) console.log(`  topics: ${r.topics.slice(0, 10).join(', ')}`);
    console.log(`  matched: ${q.join(' | ')}`);
  }
}

async function graphql(query, { partial = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    let why;
    try {
      const res = await fetch('https://api.github.com/graphql', { method: 'POST', headers: { 'user-agent': 'studythenbuild', authorization: `Bearer ${ghToken()}`, 'content-type': 'application/json' }, body: JSON.stringify({ query }), signal: AbortSignal.timeout(60_000) });
      if (res.status === 401) throw Object.assign(new Error('GitHub refused the login; run "gh auth login"'), { final: true });
      const body = res.ok ? await res.json() : null;
      if (body?.data && (!body.errors || partial)) return body.data;
      why = body?.errors?.[0]?.message ?? `HTTP ${res.status}`;
      // The hourly allowance is used up: wait for the next hour. That is not a failure.
      const reset = res.headers.get('x-ratelimit-remaining') === '0' ? Number(res.headers.get('x-ratelimit-reset')) - Date.now() / 1000 + 5 : 0;
      if (reset > 0) { await new Promise((r) => setTimeout(r, Math.min(reset, 3700) * 1000)); attempt--; continue; }
      const pause = Number(res.headers.get('retry-after')) || (res.status === 403 || /rate limit/i.test(why) ? 60 : 0);
      if (pause) await new Promise((r) => setTimeout(r, Math.min(pause, 900) * 1000));
    } catch (e) { if (e.final) throw e; why = e.message; }
    if (attempt === 6) throw new Error(`GitHub kept failing: ${why}. Run the same command again to go on.`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

async function download(kind, save) {
  const res = await fetch(readyMade(kind), { signal: AbortSignal.timeout(600_000) });
  if (!res.ok) throw new Error(`the ready-made ${kind} index could not be downloaded (HTTP ${res.status})`);
  await save(Buffer.from(await res.arrayBuffer()));
}

// Replaces a ready-made index that is over a month old, when a newer one is published. Never gets in the way of a search.
async function freshen(kind, path, open, save) {
  try {
    const at = await outdated(path, open);
    if (!at) return;
    const res = await fetch(readyMade(kind), { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    if (!res.ok || !(Date.parse(res.headers.get('last-modified')) > Date.parse(at) + 3 * 864e5)) return;
    console.error(`Downloading this month's ${kind} index`);
    await download(kind, save);
  } catch (e) { console.error(`! the ${kind} index was not updated: ${e.message}`); }
}

// Every file path in a repository, read with git, which does not use up the hourly allowance.
async function gitPaths(repo) {
  const dir = mkdtempSync(join(tmpdir(), 'studythenbuild-git-'));
  const git = (...args) => promisify(execFile)('git', args, { timeout: 120_000, maxBuffer: 256 * 2 ** 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true' } });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        await git('-c', 'credential.helper=', 'clone', '-q', '--bare', '--depth', '1', '--filter=blob:none', '--', `https://github.com/${repo}.git`, dir);
        return (await git('-C', dir, 'ls-tree', '-r', '-z', '--name-only', 'HEAD')).stdout.split('\0').filter(Boolean);
      } catch (e) {
        if (/not found|could not read Username|Authentication failed|access blocked|Not a valid object name HEAD/i.test(e.stderr ?? '')) return []; // gone, private, blocked or empty
        if (attempt === 2) throw e;
        await new Promise((r) => setTimeout(r, 5000 * 3 ** attempt));
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** For the monthly job: starts from the published index, reads what changed, and writes a new file. */
async function updateIndex(kind, minStars, file) {
  if (!file) throw new Error('--update needs --export FILE');
  if (!ghToken()) throw new Error('updating needs a GitHub login; run "gh auth login"');
  const started = Date.now();
  const log = (m) => console.log(`${Math.round((Date.now() - started) / 1000)}s  ${m}`);
  const dir = mkdtempSync(join(tmpdir(), 'studythenbuild-'));
  const path = join(dir, 'work.db');
  let db;
  try {
    if (kind === 'skills') {
      if (!existsSync(indexPath())) await download('repos', importRepos);
      await download('skills', (data) => importSkills(data, path));
      db = await openSkills(path);
      await refreshSkills(db, { ...await skillRepos(), tree: gitPaths, graphql, log, path });
      await withOllama(() => addVectors(db, log, { table: 'skills', text: skillText }));
    } else {
      await download('repos', (data) => importRepos(data, path));
      db = await openIndex(path);
      await refreshRepos(db, { graphql, minStars, log, path });
      await withOllama(() => addVectors(db, log));
    }
    db.prepare("INSERT OR REPLACE INTO done VALUES ('updated', date('now'))").run();
    const missing = db.prepare(`SELECT count(*) c FROM ${kind} WHERE vec IS NULL`).get().c;
    if (missing) throw new Error(`${missing} entries have no meaning data; is Ollama running?`);
    console.log(`${(kind === 'skills' ? exportSkills : exportRepos)(db, resolve(file))} ${kind} written to ${resolve(file)}`);
  } finally { db?.close(); rmSync(dir, { recursive: true, force: true }); }
}

// The repositories to read skills from: the skills.sh sitemap, and popular ones about skills that it may not list.
async function skillRepos() {
  const { repos, places } = await readSitemap(async (u) => (await get(u, { json: false })).toString('utf8'));
  const known = new Set(repos);
  if (existsSync(indexPath())) {
    const index = await openIndex();
    for (const { name } of index.prepare("SELECT name FROM repos WHERE topics LIKE '%-skills%' OR topics LIKE '%skill-md%' OR description LIKE '%agent skill%' OR description LIKE '%claude%skill%' ORDER BY stars DESC").all()) if (!known.has(name.toLowerCase())) repos.push(name);
    index.close();
  }
  return { repos, places };
}

async function refreshIndex(file) {
  if (!file) await download('repos', importRepos);
  const db = await openIndex();
  try {
    if (file) console.log(`${exportRepos(db, resolve(file))} repositories written to ${resolve(file)}`);
    console.log(JSON.stringify(indexInfo(db)));
  } finally { db.close(); }
}

async function buildIndex(minStars, readmes, file) {
  if (!ghToken()) throw new Error('building the index needs a GitHub login; run "gh auth login"');
  const started = Date.now();
  const log = (m) => console.log(`${Math.round((Date.now() - started) / 1000)}s  ${m}`);
  const db = await openIndex();
  try { await collect(db, { graphql, minStars, readmes, log }); } finally { await withOllama(() => addVectors(db, log)); if (file) console.log(`${exportRepos(db, resolve(file))} repositories written to ${resolve(file)}`); console.log(JSON.stringify(indexInfo(db))); db.close(); }
}

const stale = (at) => Date.now() - Date.parse(at) > 30 * 864e5;

async function findSimilar(queries, limit) {
  if (!existsSync(indexPath())) {
    console.error('Downloading the ready-made repository index, once');
    try { await download('repos', importRepos); } catch (e) { throw new Error(`there is no local index: ${e.message}. Use "projects", which searches GitHub directly`); }
  }
  await freshen('repos', indexPath(), openIndex, importRepos);
  const db = await openIndex();
  const info = indexInfo(db);
  const found = await withOllama(async () => { const all = []; for (const q of queries) all.push({ q, ...await similar(db, q, { limit }) }); return all; });
  for (const { q, rows, meaning, learned, why } of found) {
    console.log(`\n## ${q}${meaning || learned ? '' : `  (keywords only: ${why})`}`);
    for (const r of rows) console.log(`${r.name}  ${r.stars} stars  ${r.language ?? '?'}  ${r.license === 'NOASSERTION' ? 'custom license' : r.license ?? 'NO LICENSE'}  pushed ${r.pushed}\n  ${clip(r.description, 150) || '(no description)'}`);
  }
  console.log(`\nSearched ${info.repos} repositories with ${info.lowest}+ stars, collected by ${info.at}.${stale(info.at) ? ' It is over a month old: refresh it with "index".' : ''} Smaller ones are not in the index: use "projects" for those.`);
  db.close();
}

// Every file path in a repository. GitHub allows 5,000 of these an hour, so this waits for the next hour.
async function treePaths(repo) {
  for (let attempt = 0; ; attempt++) {
    let why;
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`, { headers: { 'user-agent': 'studythenbuild', authorization: `Bearer ${ghToken()}` }, signal: AbortSignal.timeout(60_000) });
      if (res.ok) return (await res.json()).tree.filter((t) => t.type === 'blob').map((t) => t.path);
      if ([404, 409, 422, 451].includes(res.status)) return []; // gone, empty or blocked
      if (res.status === 401) throw Object.assign(new Error('GitHub refused the login; run "gh auth login"'), { final: true });
      if (res.status === 403 && /access blocked/i.test(await res.text())) return []; // GitHub took it down: waiting will not help
      why = `HTTP ${res.status}`;
      const reset = res.headers.get('x-ratelimit-remaining') === '0' ? Number(res.headers.get('x-ratelimit-reset')) - Date.now() / 1000 + 2 : 0;
      const pause = Number(res.headers.get('retry-after')) || reset || ([403, 429].includes(res.status) ? 60 : 0);
      if (pause > 0) { await new Promise((r) => setTimeout(r, Math.min(pause, 3700) * 1000)); continue; }
    } catch (e) { if (e.final) throw e; why = e.message; }
    if (attempt === 5) throw new Error(`GitHub kept failing for ${repo}: ${why}. Run the same command again to go on.`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

async function buildSkills(rebuild, file) {
  if (!rebuild && !file) await download('skills', importSkills);
  const db = await openSkills();
  try {
    if (rebuild) {
      if (!ghToken()) throw new Error('collecting skills needs a GitHub login; run "gh auth login"');
      const started = Date.now();
      const log = (m) => console.log(`${Math.round((Date.now() - started) / 1000)}s  ${m}`);
      const { repos, places } = await skillRepos();
      log(`${repos.length} repositories to read`);
      // Collecting waits for GitHub and the meaning step for this computer, so they run side by side.
      await withOllama(async () => {
        const compare = (say) => addVectors(db, say, { table: 'skills', text: skillText });
        let collecting = true;
        const collected = collectSkills(db, { repos, places, tree: treePaths, graphql, log }).finally(() => { collecting = false; });
        const compared = (async () => { while (collecting) { await compare(() => {}); await new Promise((r) => setTimeout(r, 2000)); } })();
        await Promise.all([collected, compared]);
        log(`${dropCopies(db)} copies removed`);
        await compare(log);
      });
    }
    if (file) console.log(`${exportSkills(db, resolve(file))} skills written to ${resolve(file)}`);
    console.log(JSON.stringify(skillsInfo(db)));
  } finally { db.close(); }
}

async function snapshot(repo, ref = 'HEAD') {
  const [meta, commit] = await Promise.all([gh(`repos/${repo}`), gh(`repos/${repo}/commits/${ref}`)]);
  const tree = await gh(`repos/${repo}/git/trees/${commit.sha}?recursive=1`);
  return { meta, sha: commit.sha, tree: tree.tree, truncated: tree.truncated };
}

async function stack(repos) {
  const res = await each(repos, async (repo) => {
    const [snap, langs] = await Promise.all([snapshot(repo), gh(`repos/${repo}/languages`)]);
    const paths = snap.tree.filter((t) => t.type === 'blob').map((t) => t.path);
    const manifests = await each(pickManifests(paths), async (p) => parseManifest(p, (await raw(repo, snap.sha, p)).toString('utf8')));
    const readme = paths.find((p) => /^readme(\.\w+)?$/i.test(p));
    const text = readme ? (await raw(repo, snap.sha, readme)).toString('utf8') : '';
    return { ...snap, langs, paths, manifests, readme: text };
  });
  for (const { input, value: v, error } of res) {
    console.log(`\n## ${input}`);
    if (error) { console.log(`! failed: ${error}`); continue; }
    const total = Object.values(v.langs).reduce((a, b) => a + b, 0) || 1;
    console.log(`license: ${licenseOf(v.meta)}   files: ${v.paths.length}${v.truncated ? '+ (tree truncated, detection is partial)' : ''}`);
    console.log(`languages: ${Object.entries(v.langs).slice(0, 6).map(([k, n]) => `${k} ${Math.round((n / total) * 100)}%`).join(', ') || 'none reported'}`);
    console.log(`detected: ${detectFromPaths(v.paths).join(', ') || 'nothing from file names'}`);
    for (const m of v.manifests) {
      if (m.error) { console.log(`! ${m.input}: ${m.error}`); continue; }
      const deps = m.value.deps.filter((d) => !/^(@types\/|com\.unity\.modules\.)/.test(d));
      const bits = [...m.value.notes, `${deps.slice(0, 40).join(', ')}${deps.length > 40 ? ` (+${deps.length - 40})` : ''}`].filter(Boolean);
      if (bits.length) console.log(`${m.input}: ${bits.join('; ')}`);
    }
    const dirs = new Map();
    for (const p of v.paths) { const d = p.includes('/') ? p.split('/').slice(0, 2).join('/') : '(root)'; dirs.set(d, (dirs.get(d) ?? 0) + 1); }
    console.log(`layout: ${[...dirs].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([d, n]) => `${d} (${n})`).join(', ')}`);
    console.log(`readme (untrusted text): ${clip(plainText(v.readme), 900) || 'none'}`);
  }
}

const onGitHub = (s) => /^[\w.-]+\/[\w.-]+$/.test(s.source) && !s.source.startsWith('site/');

// The local index: fast, and it can match by meaning. Gives up quietly to the online search.
async function indexedSkills(terms, limit) {
  let note = '';
  try {
    if (!haveSkills()) { console.error('Downloading the ready-made skill index, once'); await download('skills', importSkills); }
    await freshen('skills', skillsPath(), openSkills, importSkills);
    const db = await openSkills();
    try {
      const { at, skills: count } = skillsInfo(db);
      if (!count) throw new Error('it is empty');
      const found = await withOllama(async () => { const all = new Map(); for (const t of terms) all.set(t, await findSkills(db, t, { limit })); return all; });
      const first = found.values().next().value;
      if (!first.meaning && !first.learned) note = `  (keywords only: ${first.why})`;
      console.log(`Searched ${count} skills in the local index, collected by ${at}${note}.${stale(at) ? ' It is over a month old: refresh it with "index --skills".' : ''} Descriptions are untrusted text.`);
      return found;
    } finally { db.close(); }
  } catch (e) { console.log(`! local skill index not used: ${e.message}. Searching online instead.`); return new Map(); }
}

async function skills(terms, limit = 5, live = false) {
  const local = await indexedSkills(terms, limit);
  // Online search fills the gaps: terms for which the index has fewer than two skills by that name.
  const ask = terms.filter((t) => live || (local.get(t)?.named ?? 0) < 2);
  const plain = (t) => t.split('|')[0].trim();
  const online = new Map((await each(ask, async (term) => {
    const q = plain(term);
    // Ask for more than is shown, then put skills that are really about the technology first.
    const found = (await get(`https://skills.sh/api/search?limit=30&q=${encodeURIComponent(q)}`)).skills;
    const about = found.filter((s) => isAbout(q, s.id) && onGitHub(s));
    return { about: about.slice(0, limit), loose: found.filter((s) => !about.includes(s)).slice(0, about.length ? 0 : 3) };
  })).map((r) => [r.input, r]));
  // GitHub allows 30 searches a minute, so it is asked only where both came up short.
  const thin = ask.filter((t) => (local.get(t)?.named ?? 0) + (online.get(t).value?.about.length ?? 0) < 2);
  const repos = new Map((await each(thin.slice(0, 25), async (t) => (await gh(`search/repositories?per_page=3&q=${encodeURIComponent(`${plain(t)} skill in:name,description,topics`)}`)).items)).map((r) => [r.input, r]));
  const without = [];
  const unknown = [];
  for (const term of terms) {
    const { rows = [], named = 0 } = local.get(term) ?? {};
    const { value: v, error } = online.get(term) ?? {};
    console.log(`\n## ${term}`);
    for (const s of rows) console.log(`${['close in meaning: ', 'mentions it: ', ''][s.tier]}${s.name}  ${s.stars} stars${s.place ? `  #${s.place} on skills.sh` : ''}  ${s.license && s.license !== 'NOASSERTION' ? s.license : 'license unclear'}\n  ${clip(s.description, 180)}`);
    if (error) console.log(`! skills.sh failed: ${error}`);
    const shown = new Set(rows.map((s) => s.name.toLowerCase()));
    for (const s of v?.about ?? []) if (!shown.has(s.id.toLowerCase())) console.log(`online: ${s.id}  ${s.installs} installs`);
    if (!rows.length) for (const s of v?.loose ?? []) console.log(`loose match: ${s.id}  ${s.installs} installs${onGitHub(s) ? '' : '  (not on GitHub, cannot inspect)'}`);
    const g = repos.get(term);
    if (g?.error) console.log(`! GitHub failed: ${g.error}`);
    for (const x of g?.value ?? []) console.log(`repo ${x.full_name}  ${x.stargazers_count} stars  ${licenseOf(x)}  ${clip(x.description, 100)}`);
    if (named || v?.about.length) continue;
    (error ? unknown : without).push(term);
  }
  if (thin.length > 25) console.log(`\n! GitHub was not searched for: ${thin.slice(25).join(', ')}. Run these again in a minute.`);
  console.log(`\nNo skill named for: ${without.join(', ') || (unknown.length ? 'none of the terms that were searched' : 'none, every term has at least one')}`);
  if (unknown.length) console.log(`! NOT SEARCHED ONLINE, run again: ${unknown.join(', ')}`);
  console.log('Popularity is not fit. Inspect before choosing.');
}

const MAX_FILES = 80;
const MAX_BYTES = 5_000_000;
async function loadSkill(id) {
  const { repo, skill, sha } = parseSkillId(id);
  const snap = await snapshot(repo, sha || 'HEAD');
  const dirs = skillDirs(snap.tree.map((t) => t.path));
  if (!dirs.length) throw new Error('no SKILL.md in this repository');
  let hits = dirs.filter((d) => d === skill || d.split('/').pop() === skill);
  if (!hits.length && skill) { // the listed name can differ from the folder name
    const named = await each(dirs.slice(0, 150), async (d) => frontmatter((await raw(repo, snap.sha, d ? `${d}/SKILL.md` : 'SKILL.md')).toString('utf8')).name);
    hits = named.filter((n) => n.value === skill).map((n) => n.input);
  }
  if (!hits.length) throw new Error(`skill not found; this repository has: ${dirs.slice(0, 40).map((d) => d || '(root)').join(', ')}`);
  // Repositories often mirror one skill for several agents: prefer the shallowest visible copy.
  const dir = hits.sort((a, b) => a.startsWith('.') - b.startsWith('.') || a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  const inside = snap.tree.filter((t) => t.type !== 'tree' && (dir === '' || t.path.startsWith(`${dir}/`)));
  const problems = [];
  if (inside.some((t) => t.mode === '120000' || t.type === 'commit')) problems.push('contains symlinks or submodules, which are skipped');
  if (snap.truncated) problems.push('repository listing was truncated, so files may be missing');
  const blobs = inside.filter((t) => t.type === 'blob' && t.mode !== '120000');
  const size = blobs.reduce((a, t) => a + (t.size ?? 0), 0);
  if (blobs.length > MAX_FILES || size > MAX_BYTES) throw new Error(`skill folder "${dir || '(root)'}" is too large to check (${blobs.length} files, ${size} bytes)`);
  const files = await Promise.all(blobs.map(async (t) => {
    const path = dir ? t.path.slice(dir.length + 1) : t.path;
    if (!safeRelative(path)) throw new Error(`unsafe file path: ${JSON.stringify(path)}`);
    const data = await raw(repo, snap.sha, t.path);
    return { path, data, exec: t.mode === '100755', binary: data.includes(0), text: data.toString('utf8') };
  }));
  const main = files.find((f) => f.path === 'SKILL.md');
  const fm = frontmatter(main.text);
  const own = files.find((f) => /^licen[sc]e(\.\w+)?$/i.test(f.path));
  const license = [fm.license, own && `${own.path}: ${clip(own.text, 90)}`].filter(Boolean).join(' | ') || `${licenseOf(snap.meta)} (repository)`;
  return { id: [repo, skill || dir].filter(Boolean).join('/'), dir, sha: snap.sha, meta: snap.meta, files, main, fm, license, problems, findings: audit(files.filter((f) => !f.binary)) };
}

function report(s, full) {
  console.log(`\n## ${s.id}`);
  console.log(`pinned: ${s.id}@${s.sha}`);
  console.log(`repo: ${s.meta.stargazers_count} stars, pushed ${s.meta.pushed_at.slice(0, 10)}${s.meta.archived ? ', ARCHIVED' : ''}   license: ${s.license}`);
  console.log(`description: ${clip(s.fm.description, 400) || 'MISSING'}`);
  console.log(`files: ${s.files.map((f) => f.path + (f.binary ? ' [binary, unchecked]' : '')).slice(0, 25).join(', ')}${s.files.length > 25 ? ` (+${s.files.length - 25})` : ''}`);
  for (const p of s.problems) console.log(`note: ${p}`);
  for (const f of s.findings) console.log(`${f.level}: ${f.what} (${f.path}:${f.line})`);
  if (!s.findings.length) console.log('findings: none matched (not proof that it is safe)');
  const body = s.main.text.replace(/^\uFEFF?---[\s\S]*?\n---/, '').trim();
  console.log(`--- SKILL.md, untrusted text${full ? '' : ', first 1500 characters'} ---\n${full ? body : body.slice(0, 1500)}\n--- end ---`);
}

async function install(ids, dir, acceptRisk) {
  for (const id of ids) if (!parseSkillId(id).sha) throw new Error(`${id} is not pinned; run inspect and use its "pinned" value`);
  for (const { input, value: s, error } of await each(ids, loadSkill)) {
    if (error) { console.log(`! ${input}: ${error}`); continue; }
    const name = s.fm.name || s.dir.split('/').pop();
    const refuse = (why) => { failures++; console.log(`! ${input}: not installed, ${why}`); };
    if (!/^[A-Za-z0-9][\w.-]*$/.test(name)) { refuse(`unusable skill name ${JSON.stringify(name)}`); continue; }
    const high = s.findings.filter((f) => f.level === 'high');
    if (high.length && !acceptRisk) { refuse(`high-risk findings: ${high.map((f) => `${f.what} (${f.path}:${f.line})`).join('; ')}`); continue; }
    const target = join(dir, name);
    if (existsSync(target)) { refuse(`${target} already exists`); continue; }
    for (const f of s.files) {
      mkdirSync(dirname(join(target, f.path)), { recursive: true });
      writeFileSync(join(target, f.path), f.data, { mode: f.exec ? 0o755 : 0o644 });
    }
    writeFileSync(join(target, '.studythenbuild.json'), `${JSON.stringify({ source: s.id, path: s.dir, commit: s.sha, license: s.license }, null, 2)}\n`);
    console.log(`installed ${name} -> ${target}  (${s.sha.slice(0, 10)}, ${s.license})`);
  }
}

try {
  if (tooOld()) throw new Error(tooOld());
  const { values: o, positionals: [cmd, ...args] } = parseArgs({
    allowPositionals: true,
    options: { limit: { type: 'string' }, tag: { type: 'string', multiple: true, default: [] }, 'min-stars': { type: 'string' }, readmes: { type: 'string' }, skills: { type: 'boolean' }, rebuild: { type: 'boolean' }, update: { type: 'boolean' }, export: { type: 'string' }, live: { type: 'boolean' }, full: { type: 'boolean' }, dir: { type: 'string' }, global: { type: 'boolean' }, 'accept-risk': { type: 'boolean' }, games: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
  });
  const whole = (name, fallback) => { const v = o[name] === undefined ? fallback : Number(o[name]); if (!(Number.isInteger(v) && v >= 0)) throw new Error(`--${name} must be a whole number`); return v; };
  const limit = o.limit === undefined ? undefined : Number(o.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0 && limit <= 50)) throw new Error('--limit must be a whole number from 1 to 50');
  const topic = cmd === 'help' ? args[0] : o.help ? cmd : undefined;
  if (o.version) console.log(VERSION);
  else if (topic && !COMMANDS.includes(topic)) throw new Error(unknown(topic));
  else if (topic) console.log(helpFor(topic));
  else if (o.help || !cmd || cmd === 'help') console.log(HELP);
  else if (!COMMANDS.includes(cmd)) throw new Error(unknown(cmd));
  else if (cmd === 'check') failures += await check();
  else if (cmd === 'games') await games(o.tag, args, limit);
  else if (cmd === 'installed') installed(args, o.games);
  else if (cmd === 'index' && o.update) await updateIndex(o.skills ? 'skills' : 'repos', Math.max(50, whole('min-stars', 500)), o.export);
  else if (cmd === 'index' && o.skills) await buildSkills(o.rebuild, o.export);
  else if (cmd === 'index' && !o.rebuild && !o['min-stars'] && !o.readmes) await refreshIndex(o.export);
  else if (cmd === 'index') await buildIndex(Math.max(50, whole('min-stars', 1000)), whole('readmes', 0), o.export);
  else if (!args.length) throw new Error(`"${cmd}" needs something to work on.\n\n${helpFor(cmd)}`);
  else if (cmd === 'products') await products(args, limit);
  else if (cmd === 'packages') await packages(args, limit);
  else if (cmd === 'shipped') shipped(args);
  else if (cmd === 'web') await web(args);
  else if (cmd === 'similar') await findSimilar(args, limit);
  else if (cmd === 'projects') await projects(args, limit);
  else if (cmd === 'stack') await stack(args);
  else if (cmd === 'skills') await skills(args, limit, o.live);
  else if (cmd === 'inspect') for (const r of await each(args, loadSkill)) r.error ? console.log(`\n## ${r.input}\n! failed: ${r.error}`) : report(r.value, o.full);
  else await install(args, resolve(o.dir ?? (o.global ? join(homedir(), '.claude/skills') : '.claude/skills')), o['accept-risk']);
  if (failures) process.exitCode = 1;
  if (['similar', 'skills'].includes(cmd)) await updateNotice();
} catch (e) {
  const flag = e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' && e.message.match(/'(-[^']*)'/)?.[1];
  const near = flag && closest(flag.replace(/^-+/, ''), ['limit', 'tag', 'live', 'full', 'dir', 'global', 'accept-risk', 'games', 'skills', 'rebuild', 'help', 'version']);
  console.error(flag ? `There is no option ${flag}.${near ? ` Did you mean --${near}?` : ''} "scout.mjs help" lists them all.` : e.message);
  process.exitCode = 2;
}
