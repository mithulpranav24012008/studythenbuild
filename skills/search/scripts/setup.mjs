// What a new user meets first: the setup check, the notice about a new version, and help with typing mistakes.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL, indexInfo, indexPath, openIndex } from './repos.mjs';
import { openSkills, skillsInfo, skillsPath } from './skills.mjs';

export const VERSION = '0.2.0'; // the same as in package.json and .claude-plugin/plugin.json; a test compares them
const REPO = 'mithulpranav24012008/studythenbuild';
const NEWEST = `https://raw.githubusercontent.com/${REPO}/main/package.json`;
const CACHE = join(homedir(), '.cache/studythenbuild');

const numbers = (v) => v.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
export function older(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** A message if this Node is too old to run at all, or null. */
export const tooOld = (v = process.version) => (older(v, '21.0.0') ? `This needs Node 22.13 or newer, and this computer has ${v}. Get it from https://nodejs.org and start a new session.` : null);

/** The published version, or null. Nothing about the user is sent: it reads one public file. */
async function newest(ms) {
  try {
    const res = await fetch(NEWEST, { signal: AbortSignal.timeout(ms) });
    const { version } = res.ok ? await res.json() : {};
    return /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : null;
  } catch { return null; }
}

/** How to update depends on how the skill was installed. */
export function updateCommand(here = realpathSync(dirname(fileURLToPath(import.meta.url)))) {
  if (here.split(sep).join('/').includes('/.claude/plugins/')) return 'claude plugin update studythenbuild@studythenbuild';
  const root = join(here, '../../..');
  if (existsSync(join(root, '.git')) && existsSync(join(root, 'skills/search/SKILL.md'))) return `git -C "${root}" pull`;
  return 'npx skills update search -g';
}

/** Says at most once a day that a new version is out. Never fails and never holds up a search for long. */
export async function updateNotice({ now = Date.now(), file = join(CACHE, 'version.json'), look = newest, say = console.error } = {}) {
  if (process.env.STUDYTHENBUILD_UPDATES === 'off' || process.env.CI) return;
  try {
    if (existsSync(file) && now - JSON.parse(readFileSync(file, 'utf8')).looked < 864e5) return;
  } catch { /* a damaged note is written again */ }
  const version = await look(1500);
  try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ looked: now })); } catch { /* only means it asks again */ }
  if (version && older(VERSION, version)) say(`\nstudythenbuild ${version} is out; this is ${VERSION}. To update: ${updateCommand()}`);
}

const run = (command, ...args) => { try { return execFileSync(command, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const answers = (url) => fetch(url, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r : null), () => null);

async function listLine(name, path, open, count, size) {
  if (!existsSync(path)) return ['info', `${name}: not here yet. The first search downloads it by itself (${size} MB, under a minute on most connections)`];
  try {
    const db = await open(path);
    try { const { n, at } = count(db); return n ? ['ok', `${name}: ${n.toLocaleString('en-US')} entries, from ${at}, ${Math.round(statSync(path).size / 2 ** 20)} MB`] : ['bad', `${name}: empty`, `delete ${path}; the next search downloads it again`]; } finally { db.close(); }
  } catch (e) { return ['bad', `${name}: cannot be read (${e.message})`, `delete ${path}; the next search downloads it again`]; }
}

/** Looks at everything the skill uses. Changes nothing. Returns [state, what, how to fix it] lines. */
export async function checkSetup() {
  const sqlite = !older(process.version, '22.13.0');
  const [github, login, version, ollama] = await Promise.all([
    answers('https://github.com/robots.txt'),
    process.env.GITHUB_TOKEN || process.env.GH_TOKEN ? 'token' : run('gh', 'auth', 'token') ? 'gh' : null,
    newest(8000), run('ollama', '--version')]);
  // Ollama need not be running: a search starts it and stops it again. So look for the model's file.
  const model = existsSync(join(process.env.OLLAMA_MODELS || join(homedir(), '.ollama/models'), 'manifests/registry.ollama.ai/library', MODEL));
  const lines = [];
  lines.push(sqlite ? ['ok', `Node ${process.version}`] : ['bad', `Node ${process.version}: too old for the two local lists`, 'install Node 22.13 or newer from https://nodejs.org']);
  lines.push(github ? ['ok', 'Internet: GitHub answers'] : ['bad', 'Internet: GitHub does not answer', 'check the connection, VPN or proxy']);
  if (sqlite) {
    lines.push(await listLine('Project list', indexPath(), openIndex, (db) => { const i = indexInfo(db); return { n: i.repos, at: i.at }; }, 38));
    lines.push(await listLine('Skill list', skillsPath(), openSkills, (db) => { const i = skillsInfo(db); return { n: i.skills, at: i.at }; }, 49));
  }
  const home = existsSync(CACHE) ? CACHE : homedir();
  const { bavail, bsize } = statfsSync(home);
  const free = bavail * bsize / 2 ** 30;
  lines.push(free > 1 ? ['ok', `Disk: ${free.toFixed(0)} GB free`] : ['bad', `Disk: only ${free.toFixed(1)} GB free`, 'free some space; the two lists need about 0.2 GB']);
  lines.push(login ? ['ok', 'GitHub login: found, so GitHub allows many searches'] : ['info', 'GitHub login: none. That works, but GitHub allows only a few searches a minute', 'optional: install the GitHub CLI (https://cli.github.com) and run "gh auth login"']);
  lines.push(ollama !== null && model ? ['ok', 'Ollama: found, so searches by meaning are at their best']
    : ['info', `Ollama: ${ollama === null ? 'not installed' : `here, but without ${MODEL}`}. Searches work without it and find nearly as much`, `optional: ${ollama === null ? 'install it from https://ollama.com and ' : ''}run "ollama pull ${MODEL}" (275 MB)`]);
  lines.push(version && older(VERSION, version) ? ['info', `Version ${VERSION}: ${version} is out`, updateCommand()] : ['ok', `Version ${VERSION}${version ? ', the newest' : ''}`]);
  return lines;
}

export async function check() {
  const lines = await checkSetup();
  const mark = { ok: 'OK   ', bad: 'FIX  ', info: 'note ' };
  for (const [state, what, fix] of lines) console.log(`${mark[state]}${what}${fix ? `\n     -> ${fix}` : ''}`);
  const bad = lines.filter(([s]) => s === 'bad').length;
  console.log(bad ? `\n${bad} ${bad === 1 ? 'thing needs' : 'things need'} fixing, marked FIX.` : '\nReady. Type /search and what you want to make.');
  console.log('REA, for a close look at installed apps, is optional and connects to your agent, so this check cannot see it.');
  return bad;
}

/** The word a person most likely meant, or null. Two letters swapped count as one mistake. */
export function closest(word, words) {
  const distance = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  };
  const w = String(word).toLowerCase();
  const [best] = words.map((x) => [distance(w, x), x]).sort((a, b) => a[0] - b[0]);
  const begins = w.length >= 3 && words.find((x) => x.startsWith(w));
  return best && best[0] <= Math.max(1, Math.floor(w.length / 3)) ? best[1] : begins || null;
}
