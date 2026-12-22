/** Dispose all scenes together, including unmounted native variants sharing resources. */
export function disposeModel(model) {
  const disposed = new Set();
  function release(resource) {
    if (!resource || disposed.has(resource)) return;
    disposed.add(resource);
    resource.dispose?.();
    resource.close?.();
  }
  function texture(value) {
    if (Array.isArray(value)) return value.forEach(texture);
    if (!value?.isTexture || disposed.has(value)) return;
    const image = value.source?.data ?? value.image;
    if (Array.isArray(image)) image.forEach(release);
    else release(image);
    release(value);
  }
  function material(value) {
    if (!value || disposed.has(value)) return;
    Object.values(value).forEach(texture);
    for (const uniform of Object.values(value.uniforms ?? {})) texture(uniform.value);
    release(value);
  }
  for (const root of model.scenes ?? [model.root ?? model]) {
    root.traverse(object => {
      release(object.geometry);
      release(object.skeleton);
      if (Array.isArray(object.material)) object.material.forEach(material);
      else material(object.material);
      if (object.isInstancedMesh) release(object);
    });
  }
}
