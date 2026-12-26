import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSceneTree, collectMaterials, visibleSceneRows } from '../../../src/renderer/state/scene-tree.js';

function makeColor(hex) {
  return { getHexString: () => hex };
}

function makeMaterial(name, overrides = {}) {
  return {
    name,
    type: 'MeshStandardMaterial',
    color: makeColor('ff8800'),
    metalness: 0.25,
    roughness: 0.6,
    opacity: 1,
    transparent: false,
    emissive: makeColor('000000'),
    side: 0,
    ...overrides
  };
}

test('buildSceneTree handles single scene wrapper and multiple Blender scenes', () => {
  const matA = makeMaterial('Wood');
  const mesh1 = { name: 'Leg', isMesh: true, material: matA, children: [] };
  const mesh2 = { name: 'Top', isMesh: true, material: matA, children: [] };
  const singleScene = { name: 'Scene', isScene: true, children: [mesh1, mesh2] };
  const single = buildSceneTree({ root: { name: '', isGroup: true, children: [singleScene] }, scenes: [singleScene] });
  assert.equal(single.roots.length, 2);
  assert.equal(single.totalCount, 2);
  assert.equal(single.roots[0].name, 'Leg');
  assert.equal(single.roots[0].kindLabel, 'MESH');

  const sceneB = { name: 'Props', isScene: true, children: [{ name: 'Lamp', isLight: true, children: [] }] };
  const multi = buildSceneTree({ root: { name: '', isGroup: true, children: [singleScene, sceneB] }, scenes: [singleScene, sceneB] });
  assert.equal(multi.roots.length, 2);
  assert.equal(multi.roots[0].name, 'Scene');
  assert.equal(multi.roots[0].kindLabel, 'SCENE');
  assert.equal(multi.roots[1].name, 'Props');
  assert.equal(multi.roots[1].children[0].kindLabel, 'LIGHT');
});

test('buildSceneTree handles empty/null models and fallback names', () => {
  assert.deepEqual(buildSceneTree(null), { roots: [], nodes: new Map(), totalCount: 0 });
  const unnamedMesh = { name: '', isMesh: true, children: [] };
  const tree = buildSceneTree({ root: unnamedMesh, scenes: [] });
  assert.equal(tree.roots[0].name, 'Mesh');
});

test('visibleSceneRows expands only opened nodes in depth-first order', () => {
  const child = { name: 'Child', isMesh: true, children: [] };
  const parent = { name: 'Parent', isGroup: true, children: [child] };
  const tree = buildSceneTree({ root: { name: '', isGroup: true, children: [parent] }, scenes: [] });

  assert.equal(visibleSceneRows(tree.roots, new Set()).length, 1);
  const expanded = visibleSceneRows(tree.roots, new Set([tree.roots[0].id]));
  assert.equal(expanded.length, 2);
  assert.equal(expanded[0].level, 1);
  assert.equal(expanded[1].level, 2);
  assert.equal(expanded[1].node.name, 'Child');
});

test('collectMaterials deduplicates shared materials, counts uses, and extracts PBR/texture metadata', () => {
  const wood = makeMaterial('Oak', { map: {}, normalMap: {}, roughnessMap: {}, side: 2 });
  const glass = makeMaterial('Glass', {
    type: 'MeshPhysicalMaterial',
    color: makeColor('cceeff'),
    metalness: 0,
    roughness: 0.05,
    opacity: 0.35,
    transparent: true,
    emissive: makeColor('112233')
  });
  const leg1 = { name: 'Leg1', isMesh: true, material: wood, children: [] };
  const leg2 = { name: 'Leg2', isMesh: true, material: [wood, glass], children: [] };
  const table = { name: 'Table', isGroup: true, children: [leg1, leg2] };
  const tree = buildSceneTree({ root: { name: '', isGroup: true, children: [table] }, scenes: [] });

  const all = collectMaterials(tree.roots[0]);
  assert.equal(all.length, 2);
  assert.equal(all[0].name, 'Oak');
  assert.equal(all[0].type, 'Standard');
  assert.equal(all[0].uses, 2);
  assert.equal(all[0].doubleSided, true);
  assert.equal(all[0].emissive, null);
  assert.deepEqual(all[0].textures, ['Base Color', 'Normal', 'Roughness']);

  assert.equal(all[1].name, 'Glass');
  assert.equal(all[1].type, 'Physical');
  assert.equal(all[1].uses, 1);
  assert.equal(all[1].transparent, true);
  assert.equal(all[1].opacity, 0.35);
  assert.equal(all[1].emissive, '#112233');

  // Selecting a single leaf returns only its assigned material(s).
  const single = collectMaterials(tree.roots[0].children[0]);
  assert.equal(single.length, 1);
  assert.equal(single[0].name, 'Oak');
  assert.equal(single[0].uses, 1);
});
