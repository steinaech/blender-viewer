const TEXTURE_SLOTS = [
  ['map', 'Base Color'],
  ['normalMap', 'Normal'],
  ['roughnessMap', 'Roughness'],
  ['metalnessMap', 'Metalness'],
  ['emissiveMap', 'Emissive'],
  ['aoMap', 'AO'],
  ['alphaMap', 'Alpha'],
  ['bumpMap', 'Bump'],
  ['clearcoatMap', 'Clearcoat'],
  ['transmissionMap', 'Transmission']
];

const KIND_LABELS = {
  mesh: 'MESH',
  skinned: 'SKIN',
  instanced: 'INST',
  group: 'GROUP',
  scene: 'SCENE',
  light: 'LIGHT',
  camera: 'CAM',
  points: 'PTS',
  line: 'LINE',
  object: 'OBJ'
};

/**
 * @typedef {Object} SceneTreeNode
 * @property {string} id
 * @property {string} name
 * @property {keyof typeof KIND_LABELS} kind
 * @property {string} kindLabel
 * @property {any} object
 * @property {SceneTreeNode[]} children
 * @property {any[]} materials
 */

/**
 * @typedef {Object} MaterialInfo
 * @property {string} name
 * @property {string} type
 * @property {string | null} color
 * @property {number | null} metalness
 * @property {number | null} roughness
 * @property {number | null} opacity
 * @property {boolean} transparent
 * @property {string | null} emissive
 * @property {boolean} doubleSided
 * @property {string[]} textures
 * @property {number} uses
 */

/**
 * @param {any} object
 * @returns {keyof typeof KIND_LABELS}
 */
function classifyObject(object) {
  if (object?.isSkinnedMesh) return 'skinned';
  if (object?.isInstancedMesh) return 'instanced';
  if (object?.isMesh) return 'mesh';
  if (object?.isScene) return 'scene';
  if (object?.isLight) return 'light';
  if (object?.isCamera) return 'camera';
  if (object?.isPoints) return 'points';
  if (object?.isLine) return 'line';
  if (object?.isGroup) return 'group';
  return 'object';
}

/** @param {any} object */
function fallbackName(object, kind) {
  if (object?.name && typeof object.name === 'string' && object.name.trim()) return object.name;
  const labels = {
    mesh: 'Mesh',
    skinned: 'SkinnedMesh',
    instanced: 'InstancedMesh',
    group: 'Group',
    scene: 'Scene',
    light: object?.type || 'Light',
    camera: object?.type || 'Camera',
    points: 'Points',
    line: 'Line',
    object: object?.type || 'Object'
  };
  return labels[kind] ?? 'Object';
}

/** @param {any} material */
function materialList(material) {
  if (!material) return [];
  return Array.isArray(material) ? material.filter(Boolean) : [material];
}

/**
 * Extracts a color hex string from a Three.js Color-like object.
 * @param {any} color
 * @returns {string | null}
 */
function colorHex(color) {
  if (!color) return null;
  if (typeof color.getHexString === 'function') return '#' + color.getHexString();
  return null;
}

/** @param {string | undefined} rawType */
function formatMaterialType(rawType) {
  if (!rawType) return 'Material';
  const cleaned = rawType.replace(/^Mesh/, '').replace(/Material$/, '');
  return cleaned || rawType;
}

/**
 * Converts a loaded model ({ root, scenes }) into a UI-ready hierarchy.
 * If `root` is an unnamed wrapper Group around multiple Blender scenes, each scene
 * becomes a top-level entry; if it wraps a single scene, that scene's contents appear cleanly.
 * @param {{ root: any, scenes?: any[] } | null} model
 * @returns {{ roots: SceneTreeNode[], nodes: Map<string, SceneTreeNode>, totalCount: number }}
 */
export function buildSceneTree(model) {
  /** @type {Map<string, SceneTreeNode>} */
  const nodes = new Map();
  if (!model?.root) return { roots: [], nodes, totalCount: 0 };

  let nextId = 0;

  /** @param {any} object @returns {SceneTreeNode} */
  function visit(object) {
    const id = 'obj-' + (nextId++);
    const kind = classifyObject(object);
    const children = (object.children ?? []).map(visit);
    const node = {
      id,
      name: fallbackName(object, kind),
      kind,
      kindLabel: KIND_LABELS[kind],
      object,
      children,
      materials: materialList(object.material)
    };
    nodes.set(id, node);
    return node;
  }

  let topObjects;
  if (Array.isArray(model.scenes) && model.scenes.length > 1) {
    topObjects = model.scenes;
  } else if (Array.isArray(model.scenes) && model.scenes.length === 1 && !model.root.name) {
    const scene = model.scenes[0];
    topObjects = scene.children?.length ? scene.children : [scene];
  } else if (!model.root.name && model.root.children?.length) {
    topObjects = model.root.children;
  } else {
    topObjects = [model.root];
  }

  const roots = topObjects.map(visit);
  return { roots, nodes, totalCount: nodes.size };
}

/**
 * Flattens visible tree rows according to the expanded node id set.
 * @param {SceneTreeNode[]} roots
 * @param {Set<string>} expanded
 */
export function visibleSceneRows(roots, expanded) {
  /** @type {Array<{ node: SceneTreeNode, level: number, position: number, size: number }>} */
  const rows = [];
  function walk(list, level) {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      rows.push({ node, level, position: i + 1, size: list.length });
      if (node.children.length && expanded.has(node.id)) walk(node.children, level + 1);
    }
  }
  walk(roots, 1);
  return rows;
}

/**
 * Collects unique materials assigned to a node (or across its descendants when a
 * container/group/scene node is selected), preserving encounter order and use counts.
 * @param {SceneTreeNode | null | undefined} node
 * @returns {MaterialInfo[]}
 */
export function collectMaterials(node) {
  if (!node) return [];
  /** @type {Map<any, MaterialInfo>} */
  const found = new Map();

  function record(mat) {
    if (!mat || typeof mat !== 'object') return;
    const existing = found.get(mat);
    if (existing) {
      existing.uses++;
      return;
    }
    const emissive = colorHex(mat.emissive);
    const textures = TEXTURE_SLOTS.filter(([prop]) => Boolean(mat[prop])).map(([, label]) => label);
    const opacity = typeof mat.opacity === 'number' && Number.isFinite(mat.opacity) ? mat.opacity : null;
    found.set(mat, {
      name: (typeof mat.name === 'string' && mat.name.trim()) ? mat.name : '(Unnamed material)',
      type: formatMaterialType(mat.type),
      color: colorHex(mat.color),
      metalness: typeof mat.metalness === 'number' && Number.isFinite(mat.metalness) ? mat.metalness : null,
      roughness: typeof mat.roughness === 'number' && Number.isFinite(mat.roughness) ? mat.roughness : null,
      opacity,
      transparent: mat.transparent === true,
      emissive: emissive && emissive !== '#000000' ? emissive : null,
      doubleSided: mat.side === 2,
      textures,
      uses: 1
    });
  }

  function walk(current) {
    for (const mat of current.materials) record(mat);
    for (const child of current.children) walk(child);
  }

  walk(node);
  return [...found.values()];
}
