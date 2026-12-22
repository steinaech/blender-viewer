import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SafePathError,
  decodeUrlPath,
  isInside,
  isSafeSegment,
  relKey,
  resolveInside,
  resolveReference,
  splitRelPath
} from '../../../src/main/security/safe-path.js';
import { makeTmpDir, writeTree } from '../../helpers/tmp-dir.js';

/** @type {{ dir: string, cleanup: () => Promise<void> }} */
let tmp;
let root;
let outside;

before(async () => {
  tmp = await makeTmpDir();
  root = path.join(tmp.dir, 'root');
  outside = path.join(tmp.dir, 'root2');
  await writeTree(tmp.dir, {
    'root/models/car.gltf': '{}',
    'root/models/tex #1 50%.png': 'png',
    'root/ünïcode/モデル.glb': 'glb',
    'root2/secret.png': 'secret'
  });
  await fs.symlink(outside, path.join(root, 'escape'), 'junction');
  await fs.symlink(path.join(root, 'models'), path.join(root, 'inner-link'), 'junction');
});

after(() => tmp.cleanup());

test('isSafeSegment rejects dangerous segments', () => {
  for (const bad of ['', '.', '..', 'a:b', 'file.png:stream', 'a\\b', 'a/b', 'nul', 'CON.txt', 'com1', 'x\u0000y', 'trail.', 'trail ']) {
    assert.equal(isSafeSegment(bad), false, `expected ${JSON.stringify(bad)} to be rejected`);
  }
  for (const good of ['model.glb', 'tex #1 50%.png', 'ünïcode', '.hidden', 'console.glb']) {
    assert.equal(isSafeSegment(good), true, `expected ${good} to be allowed`);
  }
});

test('splitRelPath rejects traversal, absolute, UNC, drive and backslash paths', () => {
  assert.deepEqual(splitRelPath('a/b.glb'), ['a', 'b.glb']);
  for (const bad of ['../x.glb', 'a/../../x.glb', '/abs.glb', '\\\\server\\share\\x.glb', 'C:/x.glb', 'C:x.glb', 'a\\b.glb', 'a//b.glb', 'x.glb:ads']) {
    assert.throws(() => splitRelPath(bad), SafePathError, bad);
  }
});

test('decodeUrlPath decodes once and rejects encoded traversal/separators', () => {
  assert.deepEqual(decodeUrlPath('/models/tex%20%231%2050%25.png'), ['models', 'tex #1 50%.png']);
  for (const bad of ['/%2e%2e/secret.png', '/a%2F..%2Fb', '/a%5Cb', '/..', '/a/%00', '/C%3A/x', '/%E0%A4%A', '/']) {
    assert.throws(() => decodeUrlPath(bad), SafePathError, bad);
  }
});

test('isInside is immune to prefix collisions and case-insensitive on win32', () => {
  assert.equal(isInside('C:\\root', 'C:\\root\\a', path.win32), true);
  assert.equal(isInside('C:\\root', 'C:\\ROOT\\A', path.win32), true);
  assert.equal(isInside('C:\\root', 'C:\\root2\\a', path.win32), false);
  assert.equal(isInside('C:\\root', 'C:\\', path.win32), false);
  assert.equal(isInside('C:\\root', 'D:\\root\\a', path.win32), false);
  assert.equal(isInside('C:\\root', 'C:\\root\\..foo', path.win32), true);
});

test('resolveInside resolves files and blocks junction escapes', async () => {
  const ok = await resolveInside(root, ['models', 'tex #1 50%.png']);
  assert.ok(ok.stat.isFile());
  const unicode = await resolveInside(root, ['ünïcode', 'モデル.glb']);
  assert.ok(unicode.realPath.endsWith('モデル.glb'));
  const viaInnerLink = await resolveInside(root, ['inner-link', 'car.gltf']);
  assert.ok(viaInnerLink.stat.isFile(), 'links that stay inside the root are allowed');
  await assert.rejects(resolveInside(root, ['escape', 'secret.png']), (error) => error instanceof SafePathError && error.code === 'BLOCKED');
  await assert.rejects(resolveInside(root, ['models', 'missing.png']), (error) => error instanceof SafePathError && error.code === 'NOT_FOUND');
  await assert.rejects(resolveInside(root, ['models']), (error) => error instanceof SafePathError && error.code === 'NOT_FILE');
  await assert.rejects(resolveInside(root, ['..', 'root2', 'secret.png']), (error) => error instanceof SafePathError && error.code === 'BLOCKED');
});

test('resolveReference handles relative, data and blocked URIs', () => {
  const dir = ['models', 'car'];
  assert.deepEqual(resolveReference(dir, 'car.bin'), { kind: 'relative', segments: ['models', 'car', 'car.bin'] });
  assert.deepEqual(resolveReference(dir, '../textures/a%20b.png'), { kind: 'relative', segments: ['models', 'textures', 'a b.png'] });
  assert.deepEqual(resolveReference(dir, './x.png?v=1#frag'), { kind: 'relative', segments: ['models', 'car', 'x.png'] });
  assert.equal(resolveReference(dir, 'data:application/octet-stream;base64,AAAA').kind, 'data');
  for (const bad of [
    '../../../outside.png',
    'https://example.com/a.png',
    'http://x/a.png',
    'file:///C:/secret.png',
    'C:/secret.png',
    'C:secret.png',
    '/abs.png',
    '//server/share/a.png',
    '\\\\server\\share\\a.png',
    'sub\\a.png',
    'a.png:ads',
    'a%2F..%2F..%2F..%2Fsecret.png',
    '%zz.png',
    '',
    '.'
  ]) {
    assert.equal(resolveReference(dir, bad).kind, 'blocked', bad);
  }
});

test('relKey is case- and normalization-insensitive', () => {
  assert.equal(relKey(['Models', 'Tex.PNG']), relKey(['models', 'tex.png']));
  assert.equal(relKey(['e\u0301.png']), relKey(['\u00e9.png']));
});
