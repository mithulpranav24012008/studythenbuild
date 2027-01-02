import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const link = (p) => new URL(p, import.meta.url).href; // Windows accepts only addresses here, not paths
const pin = (s) => `o/r/${s}@${'a'.repeat(40)}`;
function install(dir, ...args) {
  const r = spawnSync(process.execPath, ['--import', link('./mock-fetch.mjs'), here('../skills/search/scripts/scout.mjs'), 'install', '--dir', dir, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: 'test' } });
  return { code: r.status, out: r.stdout + r.stderr };
}
const temp = () => join(mkdtempSync(join(tmpdir(), 'studythenbuild-')), 'skills');

test('installs a pinned skill, survives a dropped connection, never overwrites', () => {
  const dir = temp();
  const first = install(dir, pin('good'));
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(readdirSync(join(dir, 'good')).sort(), ['.studythenbuild.json', 'SKILL.md', 'scripts']);
  if (process.platform !== 'win32') assert.ok(statSync(join(dir, 'good/scripts/run.sh')).mode & 0o100);
  assert.equal(JSON.parse(readFileSync(join(dir, 'good/.studythenbuild.json'))).commit, 'a'.repeat(40));
  const again = install(dir, pin('good'));
  assert.equal(again.code, 1);
  assert.match(again.out, /already exists/);
});

test('refuses unpinned, high-risk and path-escaping skills', () => {
  const dir = temp();
  for (const [id, why] of [['o/r/good', /not pinned/], [pin('evil'), /high-risk/], [pin('sneaky'), /unusable skill name/], [pin('climb'), /unsafe file path/]]) {
    const r = install(dir, id);
    assert.notEqual(r.code, 0, id);
    assert.match(r.out, why);
  }
  assert.equal(existsSync(dir), false);
  assert.equal(install(dir, '--accept-risk', pin('evil')).code, 0);
});
