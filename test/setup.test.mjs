import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, closest, older, tooOld, updateCommand, updateNotice } from '../skills/search/scripts/setup.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const scout = (...args) => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../skills/search/scripts/scout.mjs', import.meta.url)), ...args], { encoding: 'utf8', env: { ...process.env, STUDYTHENBUILD_UPDATES: 'off' } });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('the version is the same everywhere', () => {
  assert.equal(JSON.parse(read('package.json')).version, VERSION);
  assert.equal(JSON.parse(read('.claude-plugin/plugin.json')).version, VERSION);
  assert.equal(scout('--version').out.trim(), VERSION);
});

test('compares versions as numbers', () => {
  for (const [a, b] of [['0.2.0', '0.10.0'], ['0.9.9', '1.0.0'], ['v21.9.0', '22.13.0']]) { assert.ok(older(a, b)); assert.ok(!older(b, a)); }
  assert.ok(!older('1.2.3', '1.2.3'));
  assert.match(tooOld('v18.19.0'), /nodejs\.org/);
  assert.equal(tooOld('v24.0.0'), null);
});

test('says once a day that a new version is out, and stays quiet otherwise', async () => {
  const ci = process.env.CI;
  delete process.env.CI;
  const file = join(mkdtempSync(join(tmpdir(), 'studythenbuild-')), 'sub/version.json');
  const said = [];
  const go = (version, now) => updateNotice({ now, file, look: async () => version, say: (m) => said.push(m) });
  await go('99.0.0', 1e12);
  assert.equal(said.length, 1);
  assert.ok(said[0].includes('99.0.0') && said[0].includes(updateCommand()));
  await go('99.0.0', 1e12 + 1000);
  assert.equal(said.length, 1, 'not twice on one day');
  for (const v of [VERSION, '0.0.1', null]) await go(v, 1e12 + 2 * 864e5 * (said.length + 1));
  assert.equal(said.length, 1);
  process.env.STUDYTHENBUILD_UPDATES = 'off';
  await go('99.0.0', 2e12);
  assert.equal(said.length, 1);
  delete process.env.STUDYTHENBUILD_UPDATES;
  if (ci !== undefined) process.env.CI = ci;
});

test('guesses what was meant, but not wildly', () => {
  const words = ['similar', 'skills', 'install', 'installed', 'web', 'stack', 'check'];
  for (const [typed, meant] of [['similr', 'similar'], ['simialr', 'similar'], ['skill', 'skills'], ['instal', 'install'], ['wbe', 'web'], ['chekc', 'check'], ['banana', null], ['x', null]]) assert.equal(closest(typed, words), meant, typed);
});

test('mistakes get a short answer with an example, not the whole manual', () => {
  for (const [args, want] of [[['similr', 'x'], /Did you mean "similar"[\s\S]*Example:/], [['similar', 'x', '--limti', '3'], /Did you mean --limit/], [['stack'], /needs something[\s\S]*Example: scout\.mjs stack/], [['banana'], /The commands are/]]) {
    const { code, out } = scout(...args);
    assert.equal(code, 2, out);
    assert.match(out, want);
    assert.ok(out.split('\n').length < 10, out);
  }
});

test('every command is in the help, and has its own', () => {
  const all = scout('help').out;
  const commands = scout('banana').out.match(/The commands are: (.*)\./)[1].split(', ');
  for (const c of commands) {
    assert.ok(all.includes(`scout.mjs ${c} `), c);
    const own = scout('help', c);
    assert.equal(own.code, 0);
    assert.match(own.out, /Example:/);
  }
});
