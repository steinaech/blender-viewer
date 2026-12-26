import { Group, InstancedMesh, Mesh, MeshBasicMaterial, SkinnedMesh } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { events } from '../core/events.js';
import { setupScene } from './scene-setup.js';
import { createScheduler } from './render-scheduler.js';
import { worldBounds, fitBox } from './framing.js';
import { disposeModel } from './dispose.js';

/** @param {HTMLCanvasElement} canvas @param {typeof import('../../../config/viewport.json')} config
 * @param {import('../core/event-bus.js').EventBus} bus */
export function createViewport(canvas, config, bus) {
  const setup = setupScene(canvas, config);
  const { scene, view, device } = setup;
  const controls = new OrbitControls(view, canvas);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  controls.dampingFactor = config.controls.dampingFactor;
  function motion() {
    controls.enableDamping = config.controls.enableDamping && !reduced.matches;
  }
  reduced.addEventListener('change', motion);
  motion();
  const scheduler = createScheduler(() => {
    controls.update();
    device.render(scene, view);
  });
  controls.addEventListener('change', scheduler.invalidate);
  const wireframeGroup = new Group();
  wireframeGroup.name = '__wireframe_overlay__';
  const wireMaterial = new MeshBasicMaterial({
    color: 0x99d3ff,
    wireframe: true,
    transparent: true,
    opacity: 0.72,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1
  });
  scene.add(wireframeGroup);
  let model, home;
  let selectedObject = null;
  let wireframeEnabled = false;
  let atHome = true;
  controls.addEventListener('start', () => { atHome = false; });

  function clearWireframe() {
    // Shared model geometries are owned and disposed by the model, not the overlay.
    wireframeGroup.clear();
  }

  function updateWireframe() {
    clearWireframe();
    if (!wireframeEnabled || !model) {
      scheduler.invalidate();
      return;
    }
    const target = selectedObject ?? model.root;
    target.updateWorldMatrix(true, true);
    target.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry || obj.visible === false) return;
      let overlay;
      if (obj.isSkinnedMesh) {
        overlay = new SkinnedMesh(obj.geometry, wireMaterial);
        overlay.bind(obj.skeleton, obj.bindMatrix);
      } else if (obj.isInstancedMesh) {
        overlay = new InstancedMesh(obj.geometry, wireMaterial, obj.count);
        overlay.instanceMatrix.copy(obj.instanceMatrix);
      } else {
        overlay = new Mesh(obj.geometry, wireMaterial);
      }
      overlay.matrixAutoUpdate = false;
      overlay.matrix.copy(obj.matrixWorld);
      overlay.matrixWorldNeedsUpdate = true;
      overlay.frustumCulled = false;
      wireframeGroup.add(overlay);
    });
    scheduler.invalidate();
  }

  bus.on(events.objectSelected, (obj) => {
    selectedObject = obj ?? null;
    updateWireframe();
  });
  bus.on(events.toggleWireframe, () => {
    wireframeEnabled = !wireframeEnabled;
    bus.emit(events.wireframeChanged, wireframeEnabled);
    updateWireframe();
  });

  function position(box, direction) {
    // Flush residual pan and rotation before moving to a different scale.
    controls.enableDamping = false;
    controls.update();
    const fit = fitBox(box, view.aspect, config);
    view.near = fit.near;
    view.far = fit.far;
    controls.minDistance = fit.minDistance;
    controls.maxDistance = fit.maxDistance;
    controls.target.copy(fit.center);
    view.position.copy(direction).setLength(fit.distance).add(fit.center);
    view.updateProjectionMatrix();
    controls.update();
    motion();
    scheduler.invalidate();
    return !fit.empty;
  }
  function reset() {
    atHome = true;
    if (home) return position(home, view.position.clone().fromArray(config.camera.homeDirection));
  }
  bus.on(events.resetView, reset);
  bus.on(events.frameModel, () => {
    if (model) {
      atHome = false;
      position(worldBounds(model.root), view.position.clone().sub(controls.target));
    }
  });
  const container = canvas.parentElement ?? canvas;
  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    device.setPixelRatio(Math.min(devicePixelRatio, config.renderer.maxPixelRatio));
    device.setSize(width, height, false);
    view.aspect = width / height;
    view.updateProjectionMatrix();
    if (atHome) reset();
    scheduler.invalidate();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    scheduler.pause();
    bus.emit(events.lost);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    setup.rebuild();
    scheduler.resume();
    bus.emit(events.restored);
  });

  function clear() {
    clearWireframe();
    selectedObject = null;
    if (model) {
      scene.remove(model.root);
      disposeModel(model);
      model = home = null;
      device.renderLists.dispose();
    }
    canvas.setAttribute('aria-label', 'Empty 3D viewport');
    scheduler.invalidate();
  }
  return {
    clear,
    attach(next, path) {
      home = worldBounds(next.root);
      const visible = reset();
      model = next;
      selectedObject = null;
      scene.add(model.root);
      updateWireframe();
      canvas.setAttribute('aria-label', '3D view of ' + path);
      return visible;
    },
    dispose() {
      scheduler.pause();
      observer.disconnect();
      reduced.removeEventListener('change', motion);
      controls.dispose();
      clear();
      scene.remove(wireframeGroup);
      wireMaterial.dispose();
      setup.dispose();
    }
  };
}
