// -----------------------------------------------------------------------------
// Rules on every text file of the repository and on the versions: UTF-8
// without BOM, no mojibake, no control bytes, no "encrypted" wording, one
// semver version in the four places the Release workflow bumps, none written
// anywhere else.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDiscoveredDevices } from '../src/devices/index.js';
import { normalizeConfig } from '../src/config.js';
import { USER_AGENT } from '../src/api/http.js';
import { createFakeGladys } from './helpers/fakeGladys.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', '.git', 'gtfs']);
const TEXT =
  /\.(js|mjs|json|md|yml|yaml)$|^(Dockerfile|LICENSE|NOTICE|\.dockerignore|\.gitignore)$/;

function textFiles(dir = ROOT) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return textFiles(path);
    return TEXT.test(name) ? [path] : [];
  });
}

const read = (path) => readFileSync(path);
const json = (name) => JSON.parse(readFileSync(join(ROOT, name), 'utf8'));

test('every text file is UTF-8 without BOM, mojibake or control bytes', () => {
  const files = textFiles();
  assert.ok(files.length > 30, 'the walk found the repository');
  // Built at run time, so that this file does not flag itself.
  const c = (code) => String.fromCharCode(code);
  const latin = `[${c(0xa0)}-${c(0xbf)}]`;
  const mojibake = new RegExp(
    `${c(0xc3)}${latin}|${c(0xe2)}${c(0x20ac)}|${c(0xc2)}${latin}|${c(0xfffd)}`,
  );
  for (const path of files) {
    const bytes = read(path);
    const name = relative(ROOT, path);
    assert.ok(
      !(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf),
      `${name} starts with a BOM`,
    );
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assert.doesNotMatch(text, mojibake, `${name} holds mojibake`);
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(text, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/, `${name}: control`);
  }
});

test('no text says the secrets are encrypted', () => {
  const words = new RegExp(['chiffr', 'encrypt'].join('|'), 'i');
  for (const path of textFiles()) {
    if (path.endsWith('texts.test.js')) continue;
    assert.doesNotMatch(read(path).toString('utf8'), words, relative(ROOT, path));
  }
});

test('one semver version in package.json, the lock and the manifest', () => {
  const pkg = json('package.json');
  const lock = json('package-lock.json');
  const manifest = json('gladys-assistant-integration.json');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/${pkg.name}:${pkg.version}`);
  // The User-Agent reads the version from package.json, never a copy.
  assert.equal(USER_AGENT, `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`);
});

test('no version is written by hand in the code', () => {
  const { version } = json('package.json');
  const escaped = version.replaceAll('.', '\\.');
  for (const path of textFiles(join(ROOT, 'src')).concat(join(ROOT, 'index.js'))) {
    assert.doesNotMatch(read(path).toString('utf8'), new RegExp(`['"\`/]${escaped}\\b`), path);
  }
});

test('no manifest field holds a default secret, and no config key starts with gladys_', () => {
  const manifest = json('gladys-assistant-integration.json');
  for (const field of manifest.config_schema) {
    assert.ok(!field.key.startsWith('gladys_'), field.key);
    if (field.secret || field.type === 'password') {
      assert.equal(field.default, undefined, `${field.key} has a default`);
    }
  }
});

test('every published supported_options follows the core rules', () => {
  const gladys = createFakeGladys();
  let checked = 0;
  for (const language of ['en', 'fr']) {
    const config = normalizeConfig({ stops: '5100, 552@7', language });
    for (const device of buildDiscoveredDevices(gladys, config)) {
      for (const feature of device.features) {
        if (feature.supported_options === undefined) continue;
        checked += 1;
        const values = new Set();
        for (const option of feature.supported_options) {
          assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
          assert.equal(typeof option.label, 'string');
          assert.equal(option.label, option.label.trim());
          assert.ok(option.label.length > 0);
          assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
          assert.ok(!values.has(option.value));
          values.add(option.value);
        }
      }
    }
  }
  // The stop devices publish no select feature today: the loop guards the
  // day one is added.
  assert.equal(checked, 0);
});

test('the display name fits in 30 characters', () => {
  assert.ok(json('gladys-assistant-integration.json').name.length <= 30);
});
