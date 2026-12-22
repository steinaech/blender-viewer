import test from 'node:test';
import assert from 'node:assert/strict';
import { disposeModel } from '../../../src/renderer/viewport/dispose.js';
import { selectScenes } from '../../../src/renderer/viewport/model-loader.js';
import { Group } from 'three';

test('shared materials, arrays, textures, bitmaps, skeletons and geometries release once across scenes', () => {
  const calls = {};
  const track = key => () => { calls[key] = (calls[key] ?? 0) + 1; };
  const image = { close: track('bitmap') };
  const map = { isTexture: true, source: { data: image }, dispose: track('map') };
  const normalMap = { isTexture: true, image, dispose: track('normal') };
  const first = { map, normalMap, dispose: track('first') };
  const second = { map, dispose: track('second') };
  const mesh = { geometry: { dispose: track('geometry') }, skeleton: { dispose: track('skeleton') } };
  const scenes = [first, [first, second, first]].map(material => ({ traverse: visit => visit({ ...mesh, material }) }));
  disposeModel({ scenes });
  assert.deepEqual(calls, { bitmap: 1, map: 1, normal: 1, first: 1, second: 1, geometry: 1, skeleton: 1 });
});
test('native formats mount the default or first scene, Blender mounts all scenes', () => {
  const scenes = [new Group(), new Group()];
  assert.equal(selectScenes({ scenes, scene: scenes[1] }, 'glb').root, scenes[1]);
  assert.equal(selectScenes({ scenes }, 'gltf').root, scenes[0]);
  assert.deepEqual(selectScenes({ scenes }, 'blend').root.children, scenes);
});
