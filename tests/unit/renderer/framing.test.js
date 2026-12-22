import test from 'node:test';
import assert from 'node:assert/strict';
import { Box3, Vector3, Group, Mesh, BoxGeometry } from 'three';
import config from '../../../config/viewport.json' with { type: 'json' };
import { fitBox, worldBounds } from '../../../src/renderer/viewport/framing.js';

for (const [name, size, aspect] of [
  ['cube', 2, 1.8], ['portrait', 4, 0.25], ['1 mm', 0.001, 1], ['10 km', 10000, 1.6]
]) {
  test(name + ' fits limiting angle and clip planes', () => {
    const box = new Box3().setFromCenterAndSize(new Vector3(), new Vector3().setScalar(size));
    const fit = fitBox(box, aspect, config);
    const radius = size * Math.sqrt(3) / 2;
    const halfAngle = Math.atan(Math.tan(config.camera.fov * Math.PI / 360) * Math.min(1, aspect));
    assert.ok(Math.abs(fit.distance * Math.sin(halfAngle) / radius - config.camera.framingMargin) < 1e-10);
    assert.ok(fit.near > 0 && fit.near < fit.distance - radius);
    assert.ok(fit.far >= fit.maxDistance + radius);
    assert.ok(fit.minDistance > 0 && fit.minDistance < fit.distance && fit.maxDistance >= fit.distance);
    assert.equal(fit.empty, false);
  });
}
test('nested world transforms and off-origin geometry determine the center', () => {
  const root = new Group();
  const mesh = new Mesh(new BoxGeometry(2, 2, 2));
  root.position.set(8000, -100, 20);
  root.scale.setScalar(2);
  mesh.position.set(2, 1, -5);
  root.add(mesh);
  const bounds = worldBounds(root);
  assert.deepEqual(fitBox(bounds, 1, config).center.toArray(), [8004, -98, 10]);
  assert.deepEqual(bounds.getSize(new Vector3()).toArray(), [4, 4, 4]);
  mesh.visible = false;
  assert.ok(worldBounds(root).isEmpty());
});
test('empty and point boxes use finite fallback distances', () => {
  for (const box of [new Box3(), new Box3(new Vector3(), new Vector3())]) {
    const fit = fitBox(box, 0, config);
    assert.equal(fit.empty, box.isEmpty());
    assert.equal(fit.distance, config.camera.fallbackDistance);
    assert.ok(fit.near > 0 && Number.isFinite(fit.far));
  }
});
