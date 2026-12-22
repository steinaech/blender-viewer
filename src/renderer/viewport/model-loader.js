import { Group, LoadingManager } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createIssue } from '../../shared/issue-factory.js';
import { disposeModel } from './dispose.js';

const unsupported = new Set(['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu']);

export function selectScenes(gltf, format) {
  const scenes = gltf.scenes;
  const root = format === 'blend' ? new Group() : gltf.scene || scenes[0] || new Group();
  if (format === 'blend') for (const scene of scenes) root.add(scene);
  return { root, scenes };
}

/** @param {import('../../shared/contracts.js').ModelLoadReady} asset
 * @param {AbortSignal} signal @param {Function} report @param {object} catalog */
export async function loadModel(asset, signal, report, catalog) {
  const manager = new LoadingManager();
  const base = new URL('.', asset.url);
  const failures = new Map();
  const resourceIssue = (url, status) => createIssue(catalog,
    status === 403 ? 'RESOURCE_OUTSIDE_ROOT' : 'RESOURCE_LOAD_FAILED', '',
    { resource: url.startsWith('asset:') ? new URL(url).pathname : 'Embedded resource' });

  manager.setURLModifier(url => {
    signal.throwIfAborted();
    const target = new URL(url, base);
    if (target.protocol === 'blob:' || target.protocol === 'data:' ||
        (target.protocol === base.protocol && target.host === base.host)) return target.href;
    report([createIssue(catalog, 'RESOURCE_OUTSIDE_ROOT', '', { resource: target.pathname })]);
    throw new Error('Blocked external model resource');
  });
  // LoadingManager only exposes a URL. Recheck failed asset requests for a policy denial.
  manager.onError = url => {
    if (signal.aborted || failures.has(url)) return;
    failures.set(url, (async () => {
      let status;
      if (url.startsWith('asset:')) {
        try {
          const response = await fetch(url, { method: 'HEAD', signal });
          status = response.status;
        } catch { /* Network failure, or the asset was revoked. */ }
      }
      return resourceIssue(url, status);
    })());
  };
  const loader = new GLTFLoader(manager);
  loader.register(parser => {
    const missing = (parser.json.extensionsRequired ?? []).filter(name => unsupported.has(name));
    if (missing.length) throw Object.assign(new Error(missing.join(', ')), { code: 'UNSUPPORTED_EXTENSION' });
    return { name: 'ViewerExtensionCheck' };
  });

  const response = await fetch(asset.url, { signal });
  signal.throwIfAborted();
  if (!response.ok) {
    report([resourceIssue(asset.url, response.status)]);
    throw new Error('Model request failed (HTTP ' + response.status + ')');
  }
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  let model;
  try {
    const gltf = await loader.parseAsync(data, base.href);
    if (signal.aborted) {
      disposeModel(gltf);
      signal.throwIfAborted();
    }
    model = selectScenes(gltf, asset.format);
  } finally {
    if (!signal.aborted && failures.size) {
      const issues = await Promise.all(failures.values());
      if (!signal.aborted) report(issues);
    }
  }
  if (signal.aborted) {
    disposeModel(model);
    signal.throwIfAborted();
  }
  return model;
}
