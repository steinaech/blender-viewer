import { Box3, Vector3 } from 'three';

/** @param {import('three').Object3D} root */
export function worldBounds(root) {
  root.updateWorldMatrix(true, true);
  const box = new Box3();
  const bounds = new Box3();
  root.traverseVisible(object => {
    const mesh = /** @type {import('three').Mesh} */ (object);
    if (!mesh.geometry?.attributes.position?.count) return;
    const source = 'computeBoundingBox' in mesh
      ? /** @type {import('three').InstancedMesh | import('three').SkinnedMesh} */ (mesh)
      : mesh.geometry;
    if (!source.boundingBox) source.computeBoundingBox();
    if (source.boundingBox) box.union(bounds.copy(source.boundingBox).applyMatrix4(mesh.matrixWorld));
  });
  return box;
}

/** @param {Box3} box @param {number} aspect @param {typeof import('../../../config/viewport.json')} config */
export function fitBox(box, aspect, { camera, controls }) {
  const center = box.getCenter(new Vector3());
  const radius = box.getSize(new Vector3()).length() / 2;
  const empty = box.isEmpty() || !Number.isFinite(radius + center.length());
  if (empty) center.setScalar(0);
  const vertical = camera.fov * Math.PI / 360;
  const horizontal = Math.atan(Math.tan(vertical) * (aspect > 0 ? aspect : 1));
  const scale = camera.framingMargin / Math.sin(Math.min(vertical, horizontal));
  const distance = empty || !radius ? camera.fallbackDistance : radius * scale;
  const extent = distance / scale;
  return {
    center, distance, empty,
    near: extent * camera.minNearFactor,
    far: Math.max(extent * camera.maxFarFactor, distance * controls.maxDistanceFactor + extent),
    minDistance: extent * controls.minDistanceFactor,
    maxDistance: Math.max(distance, extent * controls.maxDistanceFactor)
  };
}
