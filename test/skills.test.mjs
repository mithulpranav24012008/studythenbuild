import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const skills = (...terms) => spawnSync(process.execPath, ['--import', here('./mock-skills.mjs'), here('../skills/search/scripts/scout.mjs'), 'skills', ...terms], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'test' } });

test('waits out a short limit and lists each technology separately', () => {
  const r = skills('slow', 'vite', 'none');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /## slow\no\/r\/slow/);
  assert.match(r.stdout, /## vite\no\/r\/vite/);
  assert.match(r.stdout, /loose match: o\/r\/other/);
  assert.match(r.stdout, /No skill named for: none\n/);
  assert.match(r.stderr, /waiting 1s/);
});

test('a technology that could not be searched is never reported as covered', () => {
  const r = skills('stuck', 'vite');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /NOT SEARCHED, run again: stuck/);
  assert.doesNotMatch(r.stdout, /every term has at least one/);
});
