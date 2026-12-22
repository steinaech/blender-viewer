import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeRelPathForUrl, getModelFormat, isSupportedModelFile, toPosixRelPath } from '../../../src/shared/formats.js';
import { createIssue, sortIssues } from '../../../src/shared/issue-factory.js';
import { ISSUE_CATALOG } from '../../helpers/config.js';

test('getModelFormat matches exact extensions case-insensitively', () => {
  assert.equal(getModelFormat('a/b/Car.BLEND'), 'blend');
  assert.equal(getModelFormat('x.GlB'), 'glb');
  assert.equal(getModelFormat('x.gltf'), 'gltf');
  assert.equal(getModelFormat('x.blend1'), null);
  assert.equal(getModelFormat('x.blend@'), null);
  assert.equal(getModelFormat('.blend'), null);
  assert.equal(isSupportedModelFile('folder\\model.glb'), true);
});

test('encodeRelPathForUrl encodes each segment', () => {
  assert.equal(encodeRelPathForUrl('a b/c#1/%.gltf'), 'a%20b/c%231/%25.gltf');
  assert.equal(toPosixRelPath('\\a\\b.glb'), 'a/b.glb');
});

test('createIssue applies catalog defaults and sortIssues orders by severity', () => {
  const warning = createIssue(ISSUE_CATALOG, 'MISSING_TEXTURE', 'gone', { resource: 'tex.png' });
  assert.deepEqual(warning, { code: 'MISSING_TEXTURE', severity: 'warning', source: 'exporter', message: 'gone', resource: 'tex.png' });
  const error = createIssue(ISSUE_CATALOG, 'BLENDER_NOT_FOUND', '');
  assert.equal(error.action, 'open-blender-settings');
  assert.equal(error.message, 'Blender not found');
  const info = createIssue(ISSUE_CATALOG, 'AUTOEXEC_BLOCKED', 'x');
  assert.deepEqual(sortIssues([info, warning, error]).map((i) => i.severity), ['error', 'warning', 'info']);
});
