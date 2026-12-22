import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, readProjectJson } from '../../helpers/config.js';
import { IPC_CHANNELS } from '../../../src/main/ipc/channels.js';

const PRELOAD_PATH = path.join(PROJECT_ROOT, 'src', 'preload', 'preload.cjs');
const CONTRACTS_PATH = path.join(PROJECT_ROOT, 'src', 'shared', 'contracts.js');
const preloadSource = fs.readFileSync(PRELOAD_PATH, 'utf8');
const channelsJson = readProjectJson('src/shared/ipc-channels.json');

/** Extracts the inlined `CHANNELS = Object.freeze({...})` object literal from the preload. */
function inlinedChannels() {
  const match = /const CHANNELS = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(preloadSource);
  assert.ok(match, 'preload must inline CHANNELS via Object.freeze({...})');
  /** @type {Record<string, string>} */
  const result = {};
  for (const entry of match[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)) result[entry[1]] = entry[2];
  return result;
}

test('preload inlines exactly the channels in ipc-channels.json', () => {
  assert.deepEqual(inlinedChannels(), channelsJson);
});

test('main process channel table matches ipc-channels.json', () => {
  assert.deepEqual({ ...IPC_CHANNELS }, channelsJson);
});

test('channel names are unique', () => {
  const values = Object.values(channelsJson);
  assert.equal(new Set(values).size, values.length);
});

test('preload exposes every ViewerApi method declared in contracts.js', () => {
  const contracts = fs.readFileSync(CONTRACTS_PATH, 'utf8');
  const block = /@typedef \{Object\} ViewerApi([\s\S]*?)\*\//.exec(contracts);
  assert.ok(block, 'ViewerApi typedef not found');
  const declared = [...block[1].matchAll(/@property \{.*\} (\w+)/g)].map((m) => m[1]).sort();
  const apiBlock = /const viewerApi = \{([\s\S]*?)\n\};/.exec(preloadSource);
  assert.ok(apiBlock, 'viewerApi object not found in preload');
  const exposed = [...apiBlock[1].matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepEqual(exposed, declared);
});

test('preload exposes the API as window.viewerApi via contextBridge', () => {
  assert.match(preloadSource, /contextBridge\.exposeInMainWorld\('viewerApi'/);
  assert.doesNotMatch(preloadSource, /require\((?!'electron'\))/, 'sandboxed preload may only require electron');
});
