import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/** @param {HTMLCanvasElement} canvas @param {typeof import('../../../config/viewport.json')} config */
export function setupScene(canvas, { camera, renderer, lighting, background }) {
  const device = new THREE.WebGLRenderer({ canvas, antialias: renderer.antialias });
  device.outputColorSpace = THREE.SRGBColorSpace;
  const toneMappings = { NeutralToneMapping: THREE.NeutralToneMapping };
  device.toneMapping = toneMappings[renderer.toneMapping];
  device.toneMappingExposure = renderer.toneMappingExposure;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  scene.environmentIntensity = lighting.environmentIntensity;
  const view = new THREE.PerspectiveCamera(camera.fov, 1, camera.defaultNear, camera.defaultFar);
  view.position.fromArray(camera.homeDirection).setLength(camera.fallbackDistance);
  scene.add(new THREE.HemisphereLight(lighting.hemisphereSkyColor, lighting.hemisphereGroundColor, lighting.hemisphereIntensity));
  for (const name of ['key', 'fill']) {
    const light = new THREE.DirectionalLight(lighting[name + 'Color'], lighting[name + 'Intensity']);
    light.position.fromArray(lighting[name + 'Position']);
    scene.add(light);
  }

  let environment;
  function rebuild() {
    environment?.dispose();
    const generator = new THREE.PMREMGenerator(device);
    const room = new RoomEnvironment();
    try {
      environment = generator.fromScene(room);
      scene.environment = environment.texture;
    } finally {
      room.dispose();
      generator.dispose();
    }
  }
  rebuild();
  return { scene, view, device, rebuild, dispose() { environment.dispose(); device.dispose(); } };
}
