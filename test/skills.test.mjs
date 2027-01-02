import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const link = (p) => new URL(p, import.meta.url).href; // Windows accepts only addresses here, not paths
const skills = (...terms) => spawnSync(process.execPath, ['--import', link('./mock-skills.mjs'), here('../skills/search/scripts/scout.mjs'), 'skills', ...terms], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'test', STUDYTHENBUILD_SKILLS: '/nonexistent/skills.db', STUDYTHENBUILD_OLLAMA: 'off', STUDYTHENBUILD_UPDATES: 'off' } });

test('without an index, searches online, waits out a short limit and lists each technology separately', () => {
  const r = skills('slow', 'vite', 'none');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /## slow\nonline: o\/r\/slow/);
  assert.match(r.stdout, /## vite\nonline: o\/r\/vite/);
  assert.match(r.stdout, /loose match: o\/r\/other/);
  assert.match(r.stdout, /No skill named for: none\n/);
  assert.match(r.stderr, /waiting 1s/);
});

test('a technology that could not be searched is never reported as covered', () => {
  const r = skills('stuck', 'vite');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /NOT SEARCHED ONLINE, run again: stuck/);
  assert.doesNotMatch(r.stdout, /every term has at least one/);
});
