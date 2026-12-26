import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ValidationError,
  isTrustedSender,
  validateAssetId,
  validateLoadRequest,
  validateRelPath,
  validateRequestId,
  validateUiPatch
} from '../../../src/main/ipc/validators.js';
import { APP_CONFIG } from '../../helpers/config.js';

const limits = { maxRelPathLength: APP_CONFIG.validation.maxRelPathLength };
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('validateRelPath accepts supported relative paths only', () => {
  assert.equal(validateRelPath('a/b/model.blend', limits), 'a/b/model.blend');
  assert.equal(validateRelPath('MODEL.GLTF', limits), 'MODEL.GLTF');
  for (const bad of [42, null, '', 'x.blend1', 'x.obj', '../x.glb', '/x.glb', 'C:/x.glb', 'a\\x.glb', 'x'.repeat(limits.maxRelPathLength) + '.glb']) {
    assert.throws(() => validateRelPath(bad, limits), ValidationError, String(bad).slice(0, 20));
  }
});

test('validateRequestId / validateAssetId enforce formats', () => {
  assert.equal(validateRequestId(UUID), UUID);
  assert.throws(() => validateRequestId('not-a-uuid'), ValidationError);
  assert.throws(() => validateRequestId(7), ValidationError);
  assert.equal(validateAssetId('a'.repeat(32)), 'a'.repeat(32));
  assert.throws(() => validateAssetId('A'.repeat(32)), ValidationError);
  assert.throws(() => validateAssetId('a'.repeat(31)), ValidationError);
});

test('validateLoadRequest requires exactly relPath and requestId', () => {
  assert.deepEqual(validateLoadRequest({ relPath: 'a.glb', requestId: UUID }, limits), { relPath: 'a.glb', requestId: UUID });
  assert.throws(() => validateLoadRequest({ relPath: 'a.glb', requestId: UUID, extra: 1 }, limits), ValidationError);
  assert.throws(() => validateLoadRequest(['a.glb', UUID], limits), ValidationError);
  assert.throws(() => validateLoadRequest(null, limits), ValidationError);
});

test('validateUiPatch clamps ui pane dimensions and rejects unknown keys', () => {
  const uiLimits = { minTreePaneWidth: APP_CONFIG.ui.minTreePaneWidth, maxTreePaneWidth: 900 };
  assert.deepEqual(validateUiPatch({ treePaneWidth: 300.4 }, uiLimits), { treePaneWidth: 300 });
  assert.deepEqual(validateUiPatch({ treePaneWidth: 1 }, uiLimits), { treePaneWidth: APP_CONFIG.ui.minTreePaneWidth });
  assert.deepEqual(validateUiPatch({ treePaneWidth: 5000 }, uiLimits), { treePaneWidth: 900 });
  assert.deepEqual(validateUiPatch({ inspectorPaneWidth: 320.6, inspectorSplitRatio: 0.99 }, uiLimits), {
    inspectorPaneWidth: 321,
    inspectorSplitRatio: 0.85
  });
  assert.deepEqual(validateUiPatch({ inspectorSplitRatio: 0.01 }, uiLimits), { inspectorSplitRatio: 0.15 });
  assert.deepEqual(validateUiPatch({}, uiLimits), {});
  for (const bad of [{ treePaneWidth: Number.NaN }, { treePaneWidth: Infinity }, { treePaneWidth: '300' }, { inspectorPaneWidth: NaN }, { inspectorSplitRatio: 'half' }, { other: 1 }, null, []]) {
    assert.throws(() => validateUiPatch(bad, uiLimits), ValidationError);
  }
});

test('isTrustedSender accepts only the app bundle top frame', () => {
  const mainFrame = { url: 'app://bundle/index.html', parent: null, frameTreeNodeId: 1 };
  assert.equal(isTrustedSender({ senderFrame: mainFrame, sender: { mainFrame } }, 'app://bundle/'), true);
  assert.equal(isTrustedSender({ senderFrame: { ...mainFrame, url: 'https://evil.test/' }, sender: { mainFrame } }, 'app://bundle/'), false);
  assert.equal(isTrustedSender({ senderFrame: { ...mainFrame, url: 'app://bundlex/' } }, 'app://bundle/'), false);
  assert.equal(isTrustedSender({ senderFrame: { url: 'app://bundle/x', parent: mainFrame, frameTreeNodeId: 2 }, sender: { mainFrame } }, 'app://bundle/'), false);
  assert.equal(isTrustedSender({ senderFrame: { url: 'app://bundle/x', parent: null, frameTreeNodeId: 2 }, sender: { mainFrame } }, 'app://bundle/'), false);
  assert.equal(isTrustedSender({ senderFrame: null }, 'app://bundle/'), false);
});
