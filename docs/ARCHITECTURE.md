# Architecture — Blender Viewer

## Process Boundaries
1. **Electron Main (`src/main/`)**: Node.js process owning filesystem access, settings, recursive folder scanning, headless Blender execution, disk caching, IPC validation, and custom protocol serving (`app://bundle/` and `asset://<token>/`).
2. **Preload (`src/preload/preload.cjs`)**: Sandboxed bridge exposing only `window.viewerApi`. Channel names are inlined (since `sandbox: true` disallows local `require`) and verified against `src/shared/ipc-channels.json` by unit tests.
3. **Renderer (`src/renderer/`)**: Plain ES modules with zero Node integration. Loads Three.js from `node_modules/three` through `app://bundle/vendor/three/` via an import map. Never receives raw filesystem paths for models—only root-relative POSIX `relPath` strings and revocable `asset://<token>/...` URLs.
4. **Headless Blender Subprocess (`resources/blender/`)**: Runs `blender.exe --background --factory-startup --disable-autoexec` using Blender's embedded Python and a JSON job file to export `.blend` files to cached `.glb` files plus a structured JSON report.

## Asset Serving & Security
- **`app://bundle/`**: Serves `src/renderer/`, `src/shared/`, `config/`, and Three.js `build/` + `examples/jsm/`.
- **`asset://<token>/`**: Session-scoped, cryptographically random token (`assetId`: 32 lowercase hex characters) per prepared model:
  - For `.blend` cache hits/exports: authorizes only that single cached `.glb` (`asset://<token>/scene.glb`).
  - For native `.glb` / `.gltf`: authorizes the model file and its referenced relative buffers/images inside the canonical root (preserving root-relative directory paths so `GLTFLoader` resolves `../Textures/...` naturally).
  - Returns **`403`** for blocked/out-of-root/unreferenced resources and **`404`** for missing files or unknown/revoked tokens.
  - Sends CORS header restricted to the app's own origin (`app://bundle`) plus `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
  - Revoked on model switch, `releaseAsset(assetId)`, root change, window reload/renderer crash, or window close.
- Path checks normalize once, reject traversal/NUL/backslashes/colons/UNC/ADS, verify `realpath.native` containment with Windows-aware `path.relative()` (immune to prefix collisions), and reject symlinks/junctions escaping the root. UNC texture paths are blocked and never stat'd or opened so Windows credentials cannot be leaked to remote hosts.

## Multi-Scene `.blend` Policy
- Export uses `use_active_scene: false` so all Blender scenes in a `.blend` file are included in the output `.glb`.
- In the viewport, converted `.blend` models attach all entries of `gltf.scenes` under one root group; native `.glb`/`.gltf` models use `gltf.scene || gltf.scenes[0]`.
- Note: Blender 5.3.43's glTF exporter crashes with `KeyError: 'loglevel'` when `export_loglevel >= 0`, so `export_loglevel` is intentionally omitted from `exporter-options.json` (and defensively dropped by `export_glb.py`).

## Caching
- Settings live in `app.getPath('userData')/settings.json` (`%APPDATA%\blender-viewer` in dev, `%APPDATA%\Blender Viewer` when packaged).
- Converted GLBs live in `%LOCALAPPDATA%\Blender Viewer\Cache\v1\` (`<key>.glb` + atomic `<key>.json` commit marker), keeping large artifacts out of roaming profiles.
- Cache keys hash canonical source path, mtime, size, Blender version, Blender executable path/mtime/size, exporter script hash, and exporter options hash.
- Cache lookup also revalidates external texture/library dependency existence, mtime, and size.
- LRU eviction protects keys pinned by active renderer sessions.

## Adding Another Format Later
1. Add the extension to `config/app.json` and `src/shared/formats.js`.
2. Add a resolution branch in `src/main/services/model-resolver.js`.
3. Add a loader branch in `src/renderer/viewport/model-loader.js`.
