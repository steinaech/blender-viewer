I've written the plan below; nothing in the project folder was created or changed. It's also saved at `C:\Users\stein\.claude\plans\you-are-designing-an-zesty-fern-of-7b79898d-667b-4bfd-ae44-acc2c3f801e9.md`.

**Needs your approval before install:**
- **Runtime:** `three`.
- **Dev tools:** `electron`, `electron-builder`, `typescript` (type-checking only, no build step), `@types/three`.
- **Optional, later:** `@playwright/test`, for automated end-to-end UI tests.

**Main choices:**
- **No bundler or React.** Plain JavaScript modules with type checking. Three.js is loaded straight from `node_modules` through the app's own `app://` URLs.
- **Small stand-ins instead of extra packages:** built-in `node:test` for tests, and our own settings store instead of `electron-store`.
- **Stale conversions are killed.** Clicking another model stops the running Blender export instead of letting it finish in the background.
- **One trade-off needs a test to stay safe.** The sandboxed preload can't import shared files, so it repeats the IPC channel names, and a unit test checks they match the main process.

**Not yet checked against real Blender 5.3:** some exporter option names and how it routes warnings to logs. The script copes with this: it drops options Blender doesn't know and reports each one as an info issue. The `npm run test:blender` integration test is where this gets confirmed.

---

# Blender Viewer v1: Implementation Plan

## Context
`E:\Projects\blender-viewer` is empty apart from `SPEC.md`. The goal is a Windows Electron app that:
- opens a root folder and shows a pruned tree of `.blend`, `.glb` and `.gltf` files,
- renders the selected model in Three.js with its textures intact,
- converts `.blend` files to cached `.glb` through headless Blender 5.3,
- shows each scene's problems in an accordion in the top-right corner.

This plan locks the architecture, contracts and file ownership so several agents can build in parallel. It also follows your global rules:
- singletons and loose coupling
- add build tools only when truly needed
- ask before adding any dependency
- JSON for data models, and no magic numbers
- events only for cross-component work
- self-refreshing dev commands
- WCAG 2.2 AAA
- Opus owns the backend, Astra owns the frontend through a written brief, and Codex reviews large backend changes at medium effort.

---

## 1. Architecture & File Structure

There are three process boundaries:
- **Main** (Node): filesystem, Blender, cache, protocols, settings.
- **Preload**: a sandboxed, narrow, typed bridge.
- **Renderer**: plain ES modules with no Node access.

The renderer never sees absolute paths for models. It only sees `relPath` values relative to the current root and opaque `model://` URLs.

```
blender-viewer/
  package.json                 # version, scripts, electron-builder "build" block
  tsconfig.json                # allowJs + checkJs + noEmit (type-check only)
  .gitignore  README.md  CHANGELOG.md
  docs/
    ARCHITECTURE.md            # backend→frontend offer: IPC API, events, URL schemes, issue codes
    FRONTEND_BRIEF.md          # Opus→Astra brief
    BACKEND_REQUESTS.md        # Astra→Opus requests
    TECH_DEBT.md
    TESTING.md                 # manual checklist
  config/                      # all tunables; no magic numbers
    app.json                   # timeouts, cache caps, scan limits, formats, ring-buffer sizes, defaults
    viewport.json              # fov, framing margin, tone mapping, env intensity, bg, DPR cap, damping
    input-actions.json         # action → keys (remappable)
    issue-catalog.json         # code → severity, title, source, optional action
    blender-detect.json        # search roots/globs, exe name, min version
    blender-log-filters.json   # stdout/stderr noise + promotion regexes
  resources/blender/
    export_glb.py              # bpy entry script
    export_support.py          # pure helpers (no bpy), unit-testable with system Python
    exporter-options.json      # glTF exporter kwargs (single source of truth)
  src/
    shared/                    # ESM for main AND renderer (served via app://)
      contracts.js             # JSDoc typedefs
      ipc-channels.json
      issue-factory.js         # createIssue(code, message, detail) from catalog
      formats.js               # ext → format, per-segment URL encoding
    main/
      main.js                  # composition root, lifecycle, single-instance lock
      app-paths.js             # dev vs packaged paths
      window/main-window.js
      security/hardening.js    # nav/window-open/permission deny, IPC sender validation
      security/safe-path.js    # resolveInside(base, rel)
      protocols/schemes.js     # registerSchemesAsPrivileged (app, model)
      protocols/app-protocol.js
      protocols/model-protocol.js
      ipc/ipc-router.js        # wiring only
      ipc/validators.js
      services/settings-store.js  settings-migrations.js
      services/root-registry.js
      services/folder-scanner.js
      services/blender-locator.js
      services/blender-runner.js
      services/conversion-report.js
      services/conversion-service.js
      services/cache-key.js  glb-cache.js
      services/model-resolver.js  # relPath → url + issues
      util/atomic-write.js  ring-buffer.js  process-tree-kill.js
      dev/dev-reload.js
    preload/preload.cjs
    renderer/
      index.html               # CSP meta, import map, layout skeleton
      styles/tokens.css  app.css
      app.js                   # composition root
      core/event-bus.js  events.js  config.js  input-actions.js
      state/issue-store.js  tree-model.js  load-controller.js
      components/toolbar.js  tree-view.js  splitter.js  issue-accordion.js
                 loading-overlay.js  settings-dialog.js  empty-state.js
      viewport/viewport.js  scene-setup.js  render-scheduler.js
               model-loader.js  framing.js  dispose.js
  scripts/dev.mjs              # self-refreshing dev runner
  tests/
    helpers/tmp-dir.js  fake-blender.mjs  glb-inspect.js
    unit/{shared,main,renderer}/*.test.js
    python/test_export_support.py
    integration/blender-conversion.test.js  model-resolver.test.js
    fixtures/build_fixtures.py  fixtures/static/
```

**Module rules**
- Services are singletons, created once in `main.js` and passed into each other, so they can be tested with stubs.
- `ipc-router.js` holds no logic. Each handler validates its input, then calls a service.
- Renderer components talk to each other only through the event bus. Inside a component, code calls functions directly.
- Adding a new format means adding an entry in `config/app.json`, a branch in `model-resolver.js`, and a loader in `model-loader.js`. Nothing else changes.

---

## 2. Tech Stack & Dependencies

| Concern | Choice | Why |
|---|---|---|
| Shell | Electron, latest stable, exact pin | ESM main, `protocol.handle`, `net.fetch` |
| Language | Plain JS ESM + JSDoc, checked by `tsc --noEmit --checkJs` | No bundler or transpile step, but still type-safe |
| UI | Vanilla DOM components | The UI is tiny |
| 3D | `three`, exact pin | Served from `node_modules/three` via `app://` and an import map. No copy step. |
| Tests | `node:test` + Python `unittest` | No added dependency |
| Packaging | `electron-builder` (NSIS) | `extraResources` ships the Blender scripts as real files |
| Settings | Own store | Replaces `electron-store` |

**Needs approval before install:**
- Runtime: `three`.
- Dev: `electron`, `electron-builder`, `typescript` (check only), `@types/three`.
- Optional, deferred: `@playwright/test`.

**npm scripts:**
- `dev`: `node scripts/dev.mjs`. It restarts Electron when `src/main`, `src/preload`, `src/shared`, `config` or `resources` change. Renderer edits trigger a hot reload.
- `start`: `electron .`
- `test`: `node --test tests/unit`
- `test:watch`: same, with `--watch`
- `test:py`: Python unit tests
- `test:blender`: real-Blender integration tests. They skip themselves if Blender is not found.
- `typecheck` and `typecheck:watch`: `tsc`
- `dist`: `electron-builder --win`

---

## 3. Electron Security, IPC & Local Asset Serving

**Window settings:**
```js
webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false,
                  webSecurity: true, spellcheck: false, devTools: isDev }
```

**Hardening:**
- Navigation is blocked unless the URL is `app://bundle/`.
- `setWindowOpenHandler` denies every new window.
- Permission request and check handlers deny everything.
- Every IPC handler checks that `event.senderFrame.url` starts with `app://bundle/` and that the sender is the top frame.
- `app.requestSingleInstanceLock()`.

**CSP** (meta tag):
```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-<importmap>';
worker-src blob:; style-src 'self'; img-src 'self' model: blob: data:;
connect-src 'self' model: blob: data:; base-uri 'none'; form-action 'none'; object-src 'none'
```
- `wasm-unsafe-eval` and `worker-src blob:` are needed by the Draco and Basis decoders.
- A unit test recomputes the import-map hash so the CSP can't drift from the import map.

**Protocols.** Both schemes are registered before `ready` with `{standard, secure, supportFetchAPI, corsEnabled, stream}`.
- **`app://bundle/`** serves the app through a fixed mount table:

  | URL prefix | Folder |
  |---|---|
  | `/` | `src/renderer` |
  | `/shared/` | `src/shared` |
  | `/config/` | `config` |
  | `/vendor/three/build/` | `node_modules/three/build` |
  | `/vendor/three/addons/` | `node_modules/three/examples/jsm` |

  Files are served with `net.fetch(pathToFileURL(...))`, which also works inside asar.
- **`model://root/<encoded relPath>`** serves files under the current root.
  - Because the scheme is standard, GLTFLoader resolves relative `.bin` and texture URIs naturally.
  - Responses carry `Cache-Control: no-store`.
- **`model://cache/<64-hex>.glb`** must match `^[0-9a-f]{64}\.glb$` and serves only from the cache folder. Responses are `immutable`.
- Anything else returns 404. Requests outside the root return 403, which the renderer reports as `RESOURCE_OUTSIDE_ROOT`.

**`safe-path.resolveInside(baseReal, rel)`:**
1. Percent-decode each segment once. Reject NUL, `\`, `:` (blocks drive letters and NTFS alternate data streams), and a leading `/` or `\\` (UNC).
2. Run `path.resolve`, then `path.relative`. Reject if the result starts with `..` or is absolute. Comparison is case-insensitive on win32.
3. Run `realpath.native` and repeat the check. This blocks junction and symlink escapes.
4. Require the target to be a regular file.

**Preload API, `window.viewerApi`:**
```ts
interface ViewerApi {
  pickRootFolder(): Promise<RootInfo | null>;
  restoreLastRoot(): Promise<RootInfo | null>;
  scanTree(): Promise<TreeScanResult>;
  loadModel(relPath: string, requestId: string): Promise<ModelLoadResult>;
  cancelLoad(requestId: string): Promise<void>;
  onLoadProgress(cb: (p: LoadProgress) => void): () => void;
  getBlenderStatus(): Promise<BlenderStatus>;
  pickBlenderExecutable(): Promise<BlenderStatus>;
  clearBlenderOverride(): Promise<BlenderStatus>;
  getUiSettings(): Promise<UiSettings>;
  setUiSettings(patch: Partial<UiSettings>): Promise<void>;
}
type RootInfo = { name: string; displayPath: string };
type TreeNode = { kind:'dir'; name; relPath; children: TreeNode[] }
              | { kind:'file'; name; relPath; format:'blend'|'glb'|'gltf'; sizeBytes };
type TreeScanResult = { root: TreeNode|null; modelCount; truncated: boolean; skipped: string[] };
type Issue = { code; severity:'error'|'warning'|'info'; source:'blender'|'exporter'|'loader'|'cache'|'app';
               message; detail?; count?; action?: 'open-blender-settings'|'rescan' };
type ModelLoadResult = { requestId; status:'ready'; url; format; fromCache; issues: Issue[] }
                     | { requestId; status:'failed'; issues: Issue[] }
                     | { requestId; status:'cancelled' };
type LoadProgress = { requestId; stage:'cache-check'|'starting-blender'|'opening'|'auditing'|'exporting'|'finalizing' };
type BlenderStatus = { found; path|null; version|null; source:'override'|'path'|'registry'|'search'|'none'; error? };
```

- Channel names live in `ipc-channels.json`:
  - `root:pick`, `root:restore`, `tree:scan`
  - `model:load`, `model:cancel`, `model:progress`
  - `blender:status`, `blender:pick`, `blender:clear-override`
  - `settings:get-ui`, `settings:set-ui`
- The sandboxed preload can't `require` local files, so it inlines the channel names. `ipc-contract.test.js` checks they match the JSON. This is recorded in TECH_DEBT.
- `validators.js` checks every argument:
  - `relPath`: string, at most 4096 chars, supported extension.
  - `requestId`: UUID.
  - UI settings patch: whitelisted keys, numeric ranges from config.
- `loadModel` takes `relPath` only, never an absolute path. Main resolves it against `RootRegistry` with `resolveInside`.

---

## 4. Headless Blender 5.3 Conversion Pipeline

**Detection order** (`blender-locator.js`):
1. The override saved in settings.
2. A manual scan of `PATH` for `blender.exe`.
3. The registry: `HKCR\blendfile\shell\open\command`.
4. A glob search, picking the highest version:
   - `%ProgramFiles%\Blender Foundation\Blender *\blender.exe`
   - `%ProgramFiles(x86)%`
   - `%LOCALAPPDATA%\Programs\Blender Foundation`
   - Steam's `common\Blender`

Rules for every candidate:
- It is validated with `blender.exe --version` (timeout from config). The version must be at least `minVersion` (4.2; the target is 5.3).
- **`blender-launcher.exe` is rejected**, because it detaches and gives no stdout or exit code.
- The result is cached in memory and reset when the user picks a new exe or clears the override.

**Invocation** (`blender-runner.js`):
```
blender.exe --background --factory-startup --disable-autoexec --python-exit-code 9
  --python <resources>/blender/export_glb.py -- --job <cacheDir>/tmp/<key>.<nonce>.job.json
```
- `spawn` runs with no shell, `windowsHide: true` and stdout/stderr piped.
- `--disable-autoexec` stops an untrusted `.blend` from running its embedded Python.
- `--factory-startup` keeps your add-ons and preferences out of the export.
- The **job file** holds `{input, outputGlb, reportJson, exporterOptions}`. This avoids argv length and encoding problems.
- stdout and stderr each go into a ring buffer (64 KiB by default). Lines starting with `@@BV_PROGRESS` become `model:progress` events.
- **Timeout**: `conversionTimeoutMs` (default 300000). The process tree is killed and the result is `CONVERSION_TIMEOUT`.
- **Cancel**: an `AbortSignal` triggers `taskkill /PID /T /F`, falling back to `child.kill()`. Tmp files are cleaned up.

**`export_glb.py` steps:**
1. **Args**: parse the job file. Bad args → `BAD_ARGS`, exit 5.
2. **Open**: `open_mainfile(input, load_ui=False)`. On failure → `BLEND_OPEN_FAILED`, exit 3.
   - If `bpy.app.autoexec_fail` is set → info `AUTOEXEC_BLOCKED`.
   - If the file was saved by a newer Blender → warning `BLEND_NEWER_THAN_BLENDER`.
3. **Audit**: collect issues and a dependency list.
   - Libraries whose path is missing → `MISSING_LIBRARY`.
   - Images in use:
     - packed → fine
     - source `FILE` → resolve with `bpy.path.abspath(filepath_raw, library=img.library)`. Missing → `MISSING_TEXTURE`. Found → added to the dependency list.
     - source `TILED` → `UDIM_UNSUPPORTED` (only the first tile exports)
     - source `SEQUENCE` or `MOVIE` → `UNSUPPORTED_IMAGE_SOURCE`
   - Materials whose surface output isn't a supported node → `MATERIAL_APPROXIMATED`. Read `use_nodes` with `getattr`, since it is deprecated in 5.x.
   - Object types the exporter skips (volume, grease pencil, point cloud, hair) → `OBJECTS_SKIPPED`.
   - Nothing exportable → `NO_GEOMETRY`.
4. **Export**:
   - Make sure `io_scene_gltf2` is enabled.
   - Filter the job's options against the operator's RNA properties and enum items. Unknown keys or values are dropped and reported as info `EXPORTER_OPTION_UNSUPPORTED`.
   - Capture exporter messages with a `logging` handler on the root and `glTF*` loggers, plus a tee on Python-level stdout/stderr. Lines matching `^(ERROR|WARNING|INFO)\s*[:|]` become `EXPORT_ERROR` or `EXPORT_WARNING`, deduped.
   - Call `bpy.ops.export_scene.gltf(filepath=outputGlb, **opts)`. An exception or `{'CANCELLED'}` → `EXPORT_FAILED`, exit 4.
5. **Finalize**: check the GLB exists, is non-empty and has the `glTF` v2 header. Record stats and the dependency list (`{path, mtimeMs, size}`).
6. **Always** (in `finally`): write the report atomically, then exit with the code.

**`exporter-options.json`:**
```json
{ "export_format":"GLB", "use_selection":false, "use_visible":false, "use_renderable":false,
  "use_active_collection":false, "use_active_scene":true, "export_apply":true,
  "export_texcoords":true, "export_normals":true, "export_tangents":false,
  "export_materials":"EXPORT", "export_image_format":"AUTO", "export_unused_images":false,
  "export_vertex_color":"MATERIAL", "export_gn_mesh":true, "export_skins":true, "export_morph":true,
  "export_animations":false, "export_cameras":false, "export_lights":false,
  "export_extras":false, "export_yup":true, "export_draco_mesh_compression_enable":false }
```
- GLB embeds both packed and external images, so cached files are self-contained.
- `export_apply` applies modifiers so the result matches what you see in Blender.

**Report v1:**
```json
{ "reportVersion":1, "scriptVersion":"1", "blenderVersion":"5.3.0", "status":"ok|failed",
  "issues":[...], "dependencies":[{"path","mtimeMs","size"}], "droppedOptions":[], "stats":{...} }
```

**Node side** (`conversion-report.js`):
- The report is the source of truth. Severity comes from `issue-catalog.json`.
- If there is no report:
  - exit code 0 → `CONVERSION_FAILED`
  - non-zero exit → `CONVERSION_CRASHED`, with the filtered stderr tail attached
- Known Blender noise is filtered out. Unexplained error and warning lines become one deduped `BLENDER_LOG` issue.

---

## 5. Frontend / UI / Viewport

**Layout:**
- A CSS grid with columns `var(--tree-width) var(--splitter) 1fr`, a toolbar row on top, and a viewport cell that holds the canvas, overlay and accordion.
- **Splitter**:
  - `role="separator"` with `aria-value*` attributes and `tabindex=0`.
  - Pointer drag uses `setPointerCapture`; arrow keys step the width.
  - Min and max widths come from config. The width is saved (debounced). A `ResizeObserver` keeps the viewport sized.

**Toolbar:**
- Buttons: Open Folder…, Refresh, Frame and Reset View.
- Settings opens a `<dialog>` with the Blender path, version and source, plus Browse… and Use auto-detect.
- The root path is shown truncated, with the full path in a tooltip.
- Empty states: "Open a folder to begin" and "No .blend, .glb or .gltf files in this folder".

**Folder tree:**
- **Scanning** (main process):
  - Async `opendir`. Extension matching is case-insensitive and exact, so `.blend1` and `.blend@` are excluded.
  - Symlinks and junctions are not followed. Unreadable folders are skipped and listed.
  - Ignored folder names come from config.
  - Size and depth limits stop the scan and mark it `truncated`.
  - A post-order pass keeps a folder only if it has a model or a kept child.
  - Sort: folders first, then natural order.
- **Rendering**:
  - WAI-ARIA tree pattern with roving tabindex, arrow/Home/End keys, Enter to open, type-ahead, and lazy child rendering.
  - The format shows as a text badge, not colour alone.
  - Clicking a file emits `model:selected`. The active item is highlighted and scrolled into view.

**Issue accordion:**
- Always shown at the top-right of the viewport.
- The header is a button with `aria-expanded`:
  - **"No issues"** when clean, not expandable (`aria-disabled`)
  - otherwise **"N issues"**, plus counts per severity
- The list shows a severity icon and text, the message, an optional `<details>` with extra detail (such as the stderr tail), and an optional action button.
- A polite live region announces count changes.
- `IssueStore.reset(requestId)` runs when a load starts and when the scene is cleared; it collapses the panel. `add` ignores stale requests and dedupes by incrementing a count.

**Loading overlay:**
- Covers only the viewport and shows the current stage text.
- It appears after a short delay so cache hits don't flicker.
- The previous model stays visible but dimmed. On failure the viewport clears and the overlay shows "Couldn't load X, see issues".

**Load controller (stale-load handling):**
```
select(relPath):
  cancel previous (abort + api.cancelLoad)
  ctx = {requestId: uuid, abort}; current = ctx; emit load:started
  result = await api.loadModel(relPath, id); if current!==ctx return
  issueStore.add(...); if not ready → viewport.clear(); emit load:failed; return
  loaded = await modelLoader.load(url, {signal, onIssue})
  if current!==ctx → dispose(loaded.scene); return
  viewport.setModel(loaded.scene); emit load:ready
```
The main process also allows only one active request per window, as a second safeguard.

**Viewport:**
- **Renderer**: `WebGLRenderer({antialias})` with sRGB output and tone mapping from config (default `NeutralToneMapping`). Pixel ratio is capped by config.
- **Lighting**:
  - The environment is a procedural `RoomEnvironment` passed through PMREM once and set as `scene.environment`, with no background.
  - Without it, metallic PBR materials render black. A generated room isn't an HDRI rig, so this stays within the spec.
  - A weak hemisphere light fills the rest. All values come from config, and there is no lighting UI.
- **Controls**: `OrbitControls` with damping. Distance limits scale with the model's size.
- **Render on demand**: frames render on control changes, resize and model load. A loop runs only while damping settles.
- **Framing** (a pure function):
  - Take the bounding box, then its sphere.
  - Distance is `r / sin(fov/2) * margin`, along a configured home direction. Near and far planes scale with the radius.
  - An empty box falls back to a default view and adds `NO_GEOMETRY`.
  - Reset View returns to the saved home view; Frame recomputes it. Default keys are F and Home, set in `input-actions.json`.
- **Model loader**:
  - Each load gets its own `LoadingManager`. Failed URLs become `RESOURCE_LOAD_FAILED`; 403s become `RESOURCE_OUTSIDE_ROOT`.
  - Draco, KTX2 and Meshopt decoders are set up.
  - Required extensions with no handler → `UNSUPPORTED_EXTENSION`. Parse failures → `GLTF_PARSE_FAILED`.
  - Loads are aborted with `manager.abort()` if the pinned three version supports it; otherwise the result is ignored and disposed.
- **Dispose**: walk the scene and dispose each unique geometry, material, texture and skeleton, close any ImageBitmaps, then clear the renderer's render lists.
- **Context loss**: shows a `WEBGL_CONTEXT_LOST` issue and an overlay. When the context returns, the environment is rebuilt and the model reloaded.
- **Accessibility (AAA)**: 7:1 contrast, a 3px focus ring, everything reachable by keyboard, `prefers-reduced-motion` turns damping off, and the canvas has `role="img"` labelled with the model name.

**Renderer events:** `root:changed`, `tree:loaded`, `model:selected`, `load:started|progress|ready|failed`, `scene:cleared`, `issues:changed`, `view:frame|reset`, `layout:resized`, `settings:open`.

---

## 6. Persistence & Disk Caching

**Settings** (`userData/settings.json`):
```json
{ "schemaVersion":1, "lastRootDir":null, "blenderPathOverride":null,
  "ui":{"treePaneWidth":300}, "window":{...} }
```
- Defaults come from config.
- Migrations are an ordered list. A corrupt file is renamed to `settings.corrupt-<ts>.json` and defaults are used.
- Writes are debounced and atomic: tmp file, then fsync, then rename, retrying on `EPERM`/`EBUSY`.
- The last root is checked on restore; if it's gone, it's cleared.
- A Blender override is validated with `--version` before it's saved.

**Cache layout:**
```
userData/glb-cache/
  <key>.glb    <key>.json   (meta: metaVersion, sourcePath, createdAt, lastAccessAt, sizeBytes, report)
  tmp/         (<key>.<nonce>.glb / .report.json / .job.json)
```

**Cache key:**
```
sha256({ cacheSchema:1,
         source:{realpath lowercased, mtimeMs, size},
         script: sha256(export_glb.py + export_support.py),
         options: sha256(exporter-options.json),
         blender:{exe path, mtimeMs, size} })
```

**Lookup:**
- A hit needs both the GLB and its meta file, with a matching meta version.
- Every dependency in the stored report must still have the same mtime and size. Editing an external texture therefore triggers re-conversion.
- Hits return the stored issues, so conversion warnings still show on cached loads.

**Commit:**
1. Blender writes to `tmp/`.
2. Node validates the GLB header (magic, version, declared length).
3. Rename into place. If the target already exists, the tmp file is discarded.
4. Write the meta file atomically. The meta file is the commit marker.

**Concurrency:**
- Conversions in flight are deduped per key. Abort counts waiters, and Blender is killed only when none remain.
- One conversion runs at a time, and the latest request wins.
- Keys in active use are pinned against eviction.

**Eviction and cleanup** (at startup and after each commit): remove stale tmp files and orphans, then evict least-recently-used entries until the cache is under `maxCacheBytes` (default 2 GiB).

**Errors:**
- If a cache write fails, the model is still served from `tmp/` with a `CACHE_WRITE_FAILED` warning.
- If the cache folder can't be created, conversion falls back to the OS temp folder with the same warning.

---

## 7. Workstreams

**Phase 0: contract lock** (Opus, sequential):
- `package.json`, `tsconfig.json`, everything in `src/shared/*`, all `config/*.json`, `exporter-options.json`
- a preload stub with the full API
- `ARCHITECTURE.md`, `FRONTEND_BRIEF.md`, `BACKEND_REQUESTS.md`, `TECH_DEBT.md`, `CHANGELOG.md` (version 0.1.0)

Exit criteria: typecheck passes and every workstream signs off on the contracts.

**Phase 1: parallel build.** Each workstream owns its files exclusively.

| WS | Owner | Files |
|---|---|---|
| A: Shell & security | Opus | `main.js`, `app-paths.js`, `window/*`, `security/*`, `protocols/*`, `ipc/*`, `root-registry.js`, `model-resolver.js`, real `preload.cjs`, `dev-reload.js`, `scripts/dev.mjs` |
| B: Blender pipeline | Opus (+ Codex review, medium effort) | `blender-locator.js`, `blender-runner.js`, `conversion-report.js`, `conversion-service.js`, `ring-buffer.js`, `process-tree-kill.js`, `resources/blender/*.py`, `config/blender-*.json`, fixture builder, fake Blender, integration and Python tests |
| C: Persistence, cache, scan | Opus (+ Codex review, medium effort) | `settings-store.js`, `settings-migrations.js`, `cache-key.js`, `glb-cache.js`, `folder-scanner.js`, `atomic-write.js` and their tests |
| D: Renderer UI | Astra, via the brief | `index.html`, `styles/*`, `app.js`, `components/*`, `viewport.js`, `scene-setup.js`, `render-scheduler.js`, `input-actions.js` |
| E: Renderer logic | Opus | `event-bus.js`, `events.js`, `config.js`, `state/*`, `model-loader.js`, `framing.js`, `dispose.js`, renderer unit tests |

- A consumes B and C through injected interfaces, using stubs until they merge.
- D and E meet at: `LoadController.select`, `IssueStore.snapshot`, `TreeModel`, `ModelLoader.load`, `computeFraming`, `disposeObject3D`, and the bus events.

**Phase 2: integration.** Wire the real services, run the Blender integration tests and the manual checklist, profile memory, get Codex review of B and C, and work through TECH_DEBT.

**Phase 3: packaging.**
- `electron-builder` with `extraResources` for the Blender scripts and `files` covering `src`, `config` and the three.js build and addons folders.
- Smoke-test the installed build, then update the docs and changelog and bump the version.

---

## 8. Testing & Verification

**Unit tests** (`node:test`; services take injected `fs`, `spawn` and `env`):
- **safe-path**: `..`, `%2e%2e`, `%2f`, `%5c`, `C:`, UNC, alternate data streams, NUL, mixed case, a junction escape, and Unicode, `#` and `%` in names.
- **Protocol URL→file mapping**: root vs cache host, the key regex, 403/404.
- **Scanner**: empty-folder pruning, deep nesting, `.GLB` case, `.blend1` excluded, ignored folders, junctions not followed, EPERM skipped, truncation, natural sort.
- **cache-key**: each input changes the key.
- **glb-cache**: commit and lookup, dependency revalidation, GLB without meta treated as a miss, tmp cleanup, LRU eviction, pinned keys kept, rename collision, write-failure fallback.
- **blender-locator**: priority order, highest version, launcher rejected, minimum version, `--version` and registry parsing.
- **blender-runner**, using `fake-blender.mjs`: progress, timeout, abort, buffer cap, exit codes.
- **conversion-report**: valid and malformed reports, missing report with stderr, noise filtering, dedupe.
- **conversion-service**: dedupe, waiter counting, latest wins.
- **settings-store**: migrations, corrupt-file handling, atomic writes.
- **Validators**, the **IPC channel parity** test, and the **CSP hash** test.
- **Renderer logic**:
  - issue-store and tree-model
  - load-controller: rapid A→B→C applies only C and disposes the stale results
  - framing: tiny, huge and off-origin models, and an empty box
  - dispose: correct dispose counts

**Python tests** (no bpy): option filtering, log-line parsing, issue building, GLB header check, atomic report writes.

**Real Blender 5.3 integration** (skips itself if Blender isn't found):
- `build_fixtures.py` generates fixtures headlessly; none are committed.
  - a multi-object file with a packed texture and a modifier
  - external relative texture, missing texture, missing library
  - procedural material
  - empty scene
  - Unicode, `#` and spaces in the path
  - a `GLTF_SEPARATE` export (`.gltf`, `.bin`, `textures/`) and an embedded `.glb`
- Assertions:
  - The GLB is valid, with the expected node, mesh, material and image counts.
  - Each fixture produces its expected issue codes.
  - A second load is a cache hit without spawning Blender, and its issues still appear.
  - Touching the source mtime or editing the PNG triggers re-conversion.
  - Abort leaves no orphan `blender.exe` and no tmp files.
  - A 1 ms timeout produces `CONVERSION_TIMEOUT`.
- `model-resolver.test.js`: `.gltf` relative assets load end to end, and a traversal attempt gets a 403.

**Manual checklist** (`docs/TESTING.md`):
1. First launch shows the empty state. The folder picker works and empty folders are hidden.
2. Relaunch restores the root and the pane width.
3. The splitter works with mouse and keyboard, and the viewport doesn't stretch.
4. `.glb`, `.gltf` with external textures, and `.blend` all show correct textures, stage progress and tree highlighting.
5. The accordion shows "No issues" when clean, then "1 issue" with details for a missing texture, and resets on switch.
6. Clicking 5 models quickly renders only the last one and leaves no orphan Blender process.
7. Orbit, pan, zoom, F and Home work, and both 1 mm and 10 km models frame correctly.
8. A cached `.blend` reopens instantly; editing it in Blender triggers re-conversion.
9. With Blender missing, the issue shows a settings action. Browse… fixes it and auto-detect reverts.
10. Switching between 20 models brings `renderer.info.memory` back to baseline with a flat heap.
11. Everything works by keyboard and screen reader, with 7:1 contrast and reduced motion respected.
12. The installed NSIS build passes steps 4 and 8.

---

## 9. Risks, Edge Cases & Trade-offs

**Windows**
- Paths are case-insensitive, so keys and containment checks use lowercase.
- Backslashes become `/` in `relPath`. `#`, `%` and `?` are encoded per path segment.
- `subst` drives and junctions are normalized by realpath.
- Paths over 260 characters can make Blender fail, which surfaces as `BLEND_OPEN_FAILED`. UNC roots are allowed.
- OneDrive placeholders: scanning only lists and stats, so only opened files are downloaded.
- FAT/exFAT has 2 s mtime resolution; size helps catch changes.
- Antivirus can lock files during rename, so renames retry.

**Blender**
- The pipeline must call `blender.exe`, not the launcher.
- Each conversion pays a 2–5 s cold start. A warm worker process is deferred to TECH_DEBT.
- Exporter option names may change between versions; RNA filtering handles that and reports it.
- Disabling autoexec can change geometry driven by scripts; this shows as an issue.
- Procedural and non-Principled materials are approximated, with no baking in v1.
- Volumes, grease pencil and hair are skipped and reported.
- Files saved by a newer Blender produce a warning.
- Only the active scene is exported.
- UDIMs export only the first tile.
- EXR/TIFF textures become PNG, and HDR range is clamped.

**Large files**
- The timeout is configurable and progress shows by stage.
- GLB has a 2 GiB format limit.
- Running out of GPU memory is handled through context-loss recovery.
- Big `.glb` files are streamed, but parsing still holds the whole file in memory.

**`.gltf` references**
- References outside the root and `file:///` URIs are blocked and reported. This is a deliberate security trade-off.
- `data:` URIs work.
- A missing `.bin` is fatal. Missing images are reported but the model still renders.

**WebGL**
- Leaks are prevented by deep dispose on every switch and on stale results.
- Context loss recovers.
- Oversized textures are downscaled by three.
- Rendering only on demand saves GPU.

**Security**
- A `.blend` is untrusted input parsed by Blender. That's the same exposure as opening it in Blender, and its Python is disabled.
- The renderer has no Node access, a strict CSP, and URLs scoped to the root.

**Trade-offs**
- No bundler, TypeScript compile or React: JSDoc types plus `tsc` instead.
- Stale conversions are cancelled when you switch models; this can be changed in config.
- One root at a time, with a manual Refresh instead of a file watcher (watcher in TECH_DEBT).
