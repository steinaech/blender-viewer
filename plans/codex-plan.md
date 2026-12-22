# Blender Viewer — v1 Implementation Plan

**Project:** `E:\Projects\blender-viewer`  
**Platform:** Windows desktop  
**Target release:** `1.0.0`  
**Status:** Proposed implementation plan

I reviewed `SPEC.md` and inspected the installed Blender 5.3 glTF exporter source, which reports exporter version `5.3.43`. The proposed conversion settings below correspond to that installation.

No project files were created or modified. All dependencies and file structures below are proposals.

---

## 1. Architecture

### 1.1 Recommended design

Build a lightweight Electron application with three execution boundaries.

- **Electron main process** owns filesystem access, settings, directory scanning, conversion, caching and local asset serving.
- **Sandboxed renderer** owns the interface, model loading, Three.js rendering and viewport interaction.
- **Headless Blender subprocess** converts `.blend` files into self-contained GLB assets.

The renderer receives an asset URL regardless of the original model format. It never needs to understand how Blender conversion or disk caching works.

```mermaid
flowchart TB
    subgraph Renderer["Renderer — Astra"]
        UI[Application UI]
        Tree[Folder tree]
        Coordinator[Scene coordinator]
        Loader[GLTFLoader]
        Viewport[Three.js viewport]
        Issues[Issue accordion]

        UI --> Tree
        Tree --> Coordinator
        Coordinator --> Loader
        Loader --> Viewport
        Coordinator --> Issues
    end

    subgraph Bridge["Sandboxed preload"]
        API[Typed viewer API]
    end

    subgraph Main["Electron main — Opus"]
        IPC[IPC handlers]
        Settings[Settings store]
        Scanner[Directory scanner]
        Models[Model service]
        Cache[Conversion cache]
        Protocol[Asset protocol]
        Blender[Blender process manager]

        IPC --> Settings
        IPC --> Scanner
        IPC --> Models
        Models --> Cache
        Models --> Blender
        Models --> Protocol
    end

    subgraph External["External process"]
        Python[Blender 5.3 + Python exporter]
    end

    UI <--> API
    Coordinator <--> API
    API <--> IPC
    Blender --> Python
    Python --> Cache
    Loader --> Protocol
```

### 1.2 Architectural principles

- One application-level instance of each long-lived service.
- Constructor injection for dependencies and test substitutes.
- Typed events for communication between independent components.
- Separate scene preparation, loading, rendering and UI state.
- No filesystem access from the renderer.
- No HTTP server or background service in production.
- JSON for persistent settings, cache metadata, conversion reports and configurable limits.
- Native `.glb` and `.gltf` files bypass Blender entirely.
- Additional formats can be introduced through new model providers.

---

## 2. Proposed directory and file structure

```text
blender-viewer/
├── SPEC.md
├── README.md
├── CHANGELOG.md
├── package.json
├── package-lock.json
├── electron.vite.config.ts
├── electron-builder.yml
├── tsconfig.json
├── tsconfig.node.json
├── tsconfig.web.json
├── vitest.config.ts
├── .gitignore
│
├── docs/
│   ├── ARCHITECTURE.md
│   ├── FRONTEND_BRIEF.md
│   ├── BACKEND_REQUESTS.md
│   ├── TECH_DEBT.md
│   ├── SECURITY.md
│   └── VERIFICATION.md
│
├── resources/
│   ├── icon.ico
│   └── blender/
│       ├── export_scene.py
│       └── export_settings.json
│
├── src/
│   ├── shared/
│   │   ├── contracts.ts
│   │   ├── channels.ts
│   │   ├── issues.ts
│   │   ├── model-types.ts
│   │   └── limits.json
│   │
│   ├── main/
│   │   ├── index.ts
│   │   ├── application.ts
│   │   ├── window.ts
│   │   ├── ipc.ts
│   │   │
│   │   ├── settings/
│   │   │   ├── settings-store.ts
│   │   │   └── settings-schema.ts
│   │   │
│   │   ├── filesystem/
│   │   │   ├── directory-scanner.ts
│   │   │   ├── root-registry.ts
│   │   │   ├── path-policy.ts
│   │   │   └── atomic-write.ts
│   │   │
│   │   ├── assets/
│   │   │   ├── app-protocol.ts
│   │   │   ├── asset-protocol.ts
│   │   │   ├── asset-registry.ts
│   │   │   └── gltf-references.ts
│   │   │
│   │   ├── models/
│   │   │   ├── model-provider.ts
│   │   │   ├── model-service.ts
│   │   │   ├── native-provider.ts
│   │   │   ├── blend-provider.ts
│   │   │   └── load-registry.ts
│   │   │
│   │   ├── blender/
│   │   │   ├── blender-discovery.ts
│   │   │   ├── blender-runner.ts
│   │   │   ├── conversion-report.ts
│   │   │   └── process-diagnostics.ts
│   │   │
│   │   └── cache/
│   │       ├── conversion-cache.ts
│   │       ├── cache-key.ts
│   │       ├── cache-manifest.ts
│   │       └── cache-eviction.ts
│   │
│   ├── preload/
│   │   └── index.ts
│   │
│   └── renderer/
│       ├── index.html
│       ├── index.ts
│       ├── global.d.ts
│       ├── application.ts
│       │
│       ├── state/
│       │   ├── viewer-state.ts
│       │   ├── viewer-events.ts
│       │   └── scene-coordinator.ts
│       │
│       ├── ui/
│       │   ├── toolbar.ts
│       │   ├── split-pane.ts
│       │   ├── folder-tree.ts
│       │   ├── issue-accordion.ts
│       │   ├── loading-overlay.ts
│       │   └── empty-state.ts
│       │
│       ├── viewport/
│       │   ├── viewport.ts
│       │   ├── scene-loader.ts
│       │   ├── camera-framing.ts
│       │   ├── lighting.ts
│       │   ├── resource-disposal.ts
│       │   └── render-scheduler.ts
│       │
│       └── styles/
│           ├── tokens.css
│           ├── base.css
│           ├── layout.css
│           ├── tree.css
│           └── viewport.css
│
└── tests/
    ├── unit/
    │   ├── directory-scanner.test.ts
    │   ├── path-policy.test.ts
    │   ├── gltf-references.test.ts
    │   ├── cache-key.test.ts
    │   ├── conversion-cache.test.ts
    │   ├── settings-store.test.ts
    │   ├── process-diagnostics.test.ts
    │   ├── scene-coordinator.test.ts
    │   ├── camera-framing.test.ts
    │   └── resource-disposal.test.ts
    │
    ├── integration/
    │   ├── asset-protocol.test.ts
    │   ├── blender-conversion.test.ts
    │   ├── model-service.test.ts
    │   └── cancellation.test.ts
    │
    ├── smoke/
    │   ├── electron-smoke.cjs
    │   └── generate_blender_fixtures.py
    │
    └── fixtures/
        ├── README.md
        ├── native/
        │   ├── triangle.glb
        │   ├── textured.gltf
        │   ├── textured.bin
        │   └── textures/
        │       └── checker.png
        └── invalid/
            ├── corrupt.glb
            ├── missing-buffer.gltf
            └── traversal.gltf
```

Generated build output, temporary Blender fixtures, caches and installed dependencies remain outside version control.

### Module boundaries

| Module | Responsibility | Must remain independent of |
|---|---|---|
| `filesystem` | Directory scanning and path authorization | Three.js, UI |
| `assets` | Secure resource delivery | Viewport presentation |
| `models` | Choose a provider and prepare a model | DOM, WebGL |
| `blender` | Discover and execute Blender | Electron window layout |
| `cache` | Reusable conversion artifacts | Renderer state |
| `preload` | Narrow IPC bridge | Business logic |
| `renderer/state` | Scene lifecycle and coordination | Filesystem implementation |
| `renderer/ui` | Visible controls and feedback | Blender implementation |
| `renderer/viewport` | Rendering, navigation and cleanup | Directory scanning |

---

## 3. Tech stack and dependencies

### 3.1 Recommended stack

| Technology | Purpose | Justification |
|---|---|---|
| Electron | Windows desktop shell | Required by the specification |
| Three.js | WebGL renderer | Required by the specification |
| TypeScript | Application language | Shared contracts across process boundaries |
| Vanilla DOM and CSS | Interface | The interface is small enough to avoid a component framework |
| Vite | Renderer bundling and hot reload | Fast development and production asset builds |
| electron-vite | Electron build integration | Replaces custom main/preload watching and build scripts |
| electron-builder | Windows packaging | Produces an NSIS installer and unpacked distribution |
| Vitest | Automated tests | TypeScript-compatible tests with watch mode |
| Blender's embedded Python | Conversion | Uses the installed exporter and `bpy` directly |
| Node built-in modules | Filesystem, processes, hashing | Avoids utility dependencies |

The installed standalone Python 3.10.6 is unnecessary for application runtime. Blender must execute the exporter through its own embedded Python environment.

### 3.2 Proposed npm dependencies

**Runtime**

```text
three
```

**Development**

```text
electron
typescript
vite
electron-vite
electron-builder
vitest
@types/node
@types/three
```

Electron supplies its own TypeScript declarations.

I would select mutually compatible stable versions during implementation, verify compatibility with Node.js `24.21.0`, and commit the resulting lockfile.

These dependencies are proposed for approval before installation, following the project's dependency policy.

### 3.3 Deliberately avoid

- React, Vue and additional UI frameworks.
- Tailwind or CSS component libraries.
- Redux and external state libraries.
- Express or local HTTP servers.
- SQLite.
- External Python packages.
- Native Node addons.
- Dedicated process management packages.
- Third-party filesystem watchers.
- A separate Blender installation bundled with the application.

### 3.4 Development commands

| Command | Behavior |
|---|---|
| `npm run dev` | Start Electron with renderer HMR and main/preload watching |
| `npm run typecheck` | Validate all TypeScript projects |
| `npm run test` | Run automated tests once |
| `npm run test:watch` | Automatically rerun affected tests |
| `npm run test:blender` | Run real Blender integration tests |
| `npm run test:smoke` | Launch the Electron verification harness |
| `npm run build` | Build production application |
| `npm run package:dir` | Produce unpacked Windows application |
| `npm run package` | Produce Windows NSIS installer |
| `npm run verify` | Typecheck, test and build |

Use `electron-vite dev --watch` for the development command. It supports renderer hot replacement and Electron process reloading. [electron-vite development documentation](https://electron-vite.org/guide/hmr-and-hot-reloading)

### 3.5 Packaging

Use `electron-builder` with:

- Windows x64 as the initial target.
- NSIS per-user installation.
- ASAR application packaging.
- Python conversion resources copied using `extraResources`.
- Explicit inclusion of compiled application output.
- No Blender executable in the installer.

The Python script must remain accessible as a real filesystem file because Blender cannot execute a script located inside Electron's ASAR archive. [electron-builder application contents](https://www.electron.build/contents/)

---

## 4. Shared contracts and application state

Lock the contracts before parallel implementation begins.

### 4.1 Shared TypeScript types

The following are proposed interface definitions, not files to create during planning.

```ts
type ModelFormat = 'blend' | 'glb' | 'gltf';

type IssueSeverity = 'warning' | 'error';

type IssueSource =
  | 'filesystem'
  | 'blender'
  | 'exporter'
  | 'cache'
  | 'asset'
  | 'loader'
  | 'viewport';

interface SceneIssue {
  severity: IssueSeverity;
  source: IssueSource;
  code: string;
  message: string;
  detail?: string;
  resource?: string;
}

interface ModelFile {
  kind: 'file';
  id: string;
  name: string;
  format: ModelFormat;
}

interface ModelFolder {
  kind: 'folder';
  id: string;
  name: string;
  children: TreeEntry[];
}

type TreeEntry = ModelFolder | ModelFile;

interface RootSnapshot {
  id: string;
  displayPath: string;
  tree: ModelFolder;
  warnings: SceneIssue[];
}

interface BlenderStatus {
  available: boolean;
  source: 'automatic' | 'manual' | 'missing';
  executablePath?: string;
  version?: string;
}

interface InitialState {
  root: RootSnapshot | null;
  blender: BlenderStatus;
  warnings: SceneIssue[];
}

interface PrepareModelRequest {
  requestId: string;
  rootId: string;
  fileId: string;
}

interface PreparedModel {
  requestId: string;
  assetId: string;
  url: string;
  format: ModelFormat;
  cacheHit: boolean;
  issues: SceneIssue[];
}

type Result<T> =
  | { ok: true; value: T }
  | { ok: false; issues: SceneIssue[] }
  | { ok: false; cancelled: true };

interface LoadProgress {
  requestId: string;
  stage:
    | 'checking-cache'
    | 'converting'
    | 'preparing'
    | 'loading';
}
```

### 4.2 Model provider contract

```ts
interface ModelProvider {
  supports(format: ModelFormat): boolean;

  prepare(
    source: AuthorizedModelSource,
    context: PreparationContext
  ): Promise<PreparedAsset>;
}
```

Internal types such as `AuthorizedModelSource` and `PreparedAsset` remain in the main process.

Two initial providers:

- `NativeProvider` serves `.glb` and `.gltf`.
- `BlendProvider` manages conversion and cache access.

Adding another format later would primarily require a new provider and associated asset-loading support.

### 4.3 Scene state machine

```mermaid
stateDiagram-v2
    [*] --> Empty
    Empty --> Preparing: Select model
    Preparing --> Converting: Cache miss
    Preparing --> Loading: Native or cached model
    Converting --> Loading: Export succeeded
    Loading --> Ready: Scene attached
    Preparing --> Failed: Preparation error
    Converting --> Failed: Conversion error
    Loading --> Failed: Parse error
    Ready --> Preparing: Select another model
    Failed --> Preparing: Retry or select
    Loading --> Preparing: Replace request
    Converting --> Preparing: Replace request
    Ready --> Empty: Close scene
    Failed --> Empty: Close scene
```

Any state can transition to `Empty` on root replacement or scene closure.

A monotonically increasing local generation and unique request ID prevent stale asynchronous operations from changing the current scene.

---

## 5. Electron security, IPC and local asset serving

### 5.1 BrowserWindow configuration

```ts
webPreferences: {
  preload: resolvedPreloadPath,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false
}
```

Additionally:

- Deny unexpected navigation.
- Deny new renderer-created windows.
- Deny unnecessary browser permissions.
- Reject IPC from unrecognized windows, origins and subframes.
- Disable production DevTools shortcuts and developer-only interfaces.
- Never expose `ipcRenderer` directly.
- Never interpret model names, paths or diagnostic strings as HTML.
- Keep Electron current with security updates.

These boundaries follow Electron's [security guidance](https://www.electronjs.org/docs/latest/tutorial/security) and [contextBridge API](https://www.electronjs.org/docs/latest/api/context-bridge).

### 5.2 Explicit preload API

Expose one object on `window`.

```ts
interface ViewerAPI {
  initialize(): Promise<Result<InitialState>>;

  chooseRoot(): Promise<Result<RootSnapshot | null>>;

  refreshRoot(
    rootId: string
  ): Promise<Result<RootSnapshot>>;

  chooseBlender(): Promise<Result<BlenderStatus | null>>;

  resetBlenderOverride(): Promise<Result<BlenderStatus>>;

  prepareModel(
    request: PrepareModelRequest
  ): Promise<Result<PreparedModel>>;

  cancelLoad(
    requestId: string
  ): Promise<void>;

  releaseAsset(
    assetId: string
  ): Promise<void>;

  onLoadProgress(
    listener: (progress: LoadProgress) => void
  ): () => void;
}
```

Renderer access:

```ts
window.viewer.chooseRoot();
window.viewer.prepareModel(request);
```

Each IPC method maps to a fixed channel declared in `shared/channels.ts`.

There is no general-purpose channel invocation, arbitrary path-reading method or arbitrary executable-launching method.

### 5.3 IPC validation

TypeScript types do not provide runtime protection. Every IPC handler must validate:

- Calling window and main frame.
- Expected application origin.
- Argument structure and primitive types.
- Identifier lengths and formats.
- Current root ownership.
- Whether the requested file belongs to the scanned root.
- Whether the given request or asset belongs to the calling window.

All identifiers are generated or registered by the application. A renderer-provided file ID resolves through `RootRegistry` to an already-authorized path.

### 5.4 Custom application and asset protocols

Use two production URL schemes.

```text
viewer://app/index.html
asset://<random-session-token>/model/vehicle.gltf
```

Register schemes before Electron's ready event, then install handlers using `protocol.handle()` on the window's session.

The asset scheme should be standard, secure, Fetch-compatible and CORS-enabled, with no CSP bypass privilege. [Electron protocol documentation](https://www.electronjs.org/docs/latest/api/protocol)

Avoid a general-purpose `file://` renderer origin.

#### Native `.gltf` example

Filesystem:

```text
E:\Models\
├── Vehicles\
│   ├── vehicle.gltf
│   └── vehicle.bin
└── Textures\
    └── paint.png
```

The glTF references:

```text
vehicle.bin
../Textures/paint.png
```

The application supplies a URL preserving the model's root-relative directory structure:

```text
asset://a34f.../Vehicles/vehicle.gltf
```

Three.js resolves the resources to:

```text
asset://a34f.../Vehicles/vehicle.bin
asset://a34f.../Textures/paint.png
```

The protocol handler maps only authorized resources for that particular asset session.

#### Converted `.blend` example

```text
asset://b712.../scene.glb
```

This token grants access only to the specific cached GLB.

### 5.5 Resource authorization

Before exposing a native `.gltf`, inspect its JSON for external buffer and image URIs. Also inspect the JSON chunk of native GLB files that contain external references.

Build a per-session resource allowlist containing:

- The selected model file.
- Referenced external buffers.
- Referenced supported image files.

Embedded data URIs remain internal to the loader and are subject to size limits.

Reject:

- HTTP and HTTPS external model resources.
- `file:` URLs.
- Arbitrary custom schemes.
- UNC references supplied by a model.
- Drive-qualified or device paths.
- Absolute paths.
- Encoded separators or ambiguous traversal.
- Windows alternate data streams.
- Resources outside the selected root.
- Unreferenced files requested through the asset protocol.

A legitimate `../Textures/paint.png` is allowed when its resolved target stays within the selected root.

### 5.6 Windows path-traversal protection

Use a centralized `PathPolicy`.

1. Parse and validate the original resource URI before URL normalization.
2. Decode individual path segments once.
3. Reject malformed escaping, embedded separators, null bytes and forbidden Windows path forms.
4. Resolve relative references against the authorized model directory.
5. Obtain canonical paths using filesystem `realpath`.
6. Use Windows-aware `path.relative()` containment checks.
7. Reject targets on another drive or outside the canonical root.
8. Reject symlink and junction traversal under the conservative v1 policy.
9. Verify the final normalized target belongs to the asset session's allowlist.
10. Recheck authorization when opening resources and serve from validated file handles where practical.

A string prefix comparison is insufficient because `E:\Models2` shares a prefix with `E:\Models`.

Use cryptographically random session tokens, bind them to the window session, and revoke them when the model is replaced.

### 5.7 Asset delivery

Respond with explicit MIME types:

| Extension | MIME type |
|---|---|
| `.glb` | `model/gltf-binary` |
| `.gltf` | `model/gltf+json` |
| `.bin` | `application/octet-stream` |
| `.png` | `image/png` |
| `.jpg`, `.jpeg` | `image/jpeg` |
| `.webp` | `image/webp` |

Use streamed responses for large files, support `GET` and `HEAD`, return appropriate status codes, and avoid sending model bytes through IPC.

Set `X-Content-Type-Options: nosniff`, restrict CORS to the application's renderer origin and disable browser caching for revocable local asset URLs. The separate conversion cache handles expensive reuse.

### 5.8 Content Security Policy

Proposed production policy:

```text
default-src 'self';
script-src 'self';
style-src 'self';
img-src 'self' asset: data: blob:;
connect-src 'self' asset: blob: data:;
worker-src 'self' blob:;
object-src 'none';
frame-src 'none';
base-uri 'none';
form-action 'none';
```

The development policy additionally permits the specific loopback Vite development origin and HMR connection.

Production builds must exclude development exceptions.

---

## 6. Headless Blender 5.3 conversion pipeline

### 6.1 Blender discovery

`blender-discovery.ts` checks candidates in this order:

1. Previously selected manual override.
2. Known Blender installations under Windows Program Files, prioritizing compatible 5.3 installations.
3. Trusted absolute directories in `PATH`, excluding the current working directory.
4. Native executable picker when automatic discovery fails.

The verified local candidate is:

```text
C:\Program Files\Blender Foundation\Blender 5.3\blender.exe
```

Validate a candidate through a bounded `--version` execution. Probe the glTF operator and exporter version before the first conversion.

Cache successful discovery for the current session.

If a saved override disappears:

- Show a nonblocking configuration warning.
- Attempt automatic detection.
- Keep native model browsing available.
- Allow replacement through the native picker.

The renderer never submits an arbitrary command line.

### 6.2 Process invocation

Use `node:child_process.spawn()` with argument arrays.

```ts
spawn(blenderExecutable, [
  '--background',
  '--factory-startup',
  '--disable-autoexec',
  '--python-exit-code', '11',
  '--python', exporterScriptPath,
  '--',
  '--input', sourceBlendPath,
  '--output', temporaryGlbPath,
  '--report', temporaryReportPath,
  '--settings', exporterSettingsPath
], {
  shell: false,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
});
```

Blender's documented CLI supports disabling automatic script execution and returning a specified nonzero exit code when a command-line Python script fails. [Blender command-line reference](https://docs.blender.org/manual/en/dev/advanced/command_line/arguments.html?highlight=command+line)

Loading the `.blend` inside the Python script lets the script capture opening errors and initialize its report before accessing the source.

Additional process rules:

- Use absolute paths.
- Set the working directory to the application-controlled conversion workspace.
- Scrub unnecessary Python and Blender path override environment variables.
- Never enable system Python environment inheritance.
- Never execute `.blend`-embedded scripts deliberately.
- Never modify or save the original `.blend`.

### 6.3 Python exporter design

`resources/blender/export_scene.py` should use only:

```text
argparse
bpy
json
logging
os
pathlib
sys
time
traceback
```

Proposed function boundaries:

```python
parse_arguments()
initialize_report()
inspect_exporter()
open_source_file()
collect_external_dependencies()
inspect_materials()
collect_scene_statistics()
export_scene()
validate_output()
write_report()
main()
```

Execution order:

1. Parse arguments following Blender's `--` separator.
2. Initialize structured diagnostics.
3. Verify Blender and glTF exporter capabilities.
4. Open the original file.
5. Enumerate scenes and relevant objects.
6. Inspect referenced images and linked libraries.
7. Inspect materials for conversion limitations.
8. Export GLB.
9. Validate exporter return status and output.
10. Write a structured report.
11. Return normally on success or raise after reporting a fatal error.

Use:

```python
bpy.ops.wm.open_mainfile(
    filepath=input_path,
    load_ui=False,
    use_scripts=False
)
```

Check that the operator returns `FINISHED`.

Keep the source file at its original location so Blender can resolve `//` relative texture references correctly.

### 6.4 Exact proposed Blender 5.3 exporter configuration

The installed `io_scene_gltf2` source confirms the following option names.

Store these settings in `export_settings.json`.

```json
{
  "schemaVersion": 1,
  "exporterRevision": 1,
  "options": {
    "export_format": "GLB",
    "use_selection": false,
    "use_visible": false,
    "use_renderable": false,
    "use_active_collection": false,
    "use_active_scene": false,
    "export_materials": "EXPORT",
    "export_image_format": "AUTO",
    "export_keep_originals": false,
    "export_texcoords": true,
    "export_normals": true,
    "export_tangents": true,
    "export_apply": true,
    "export_yup": true,
    "export_animations": false,
    "export_current_frame": true,
    "export_skins": true,
    "export_rest_position_armature": false,
    "export_cameras": false,
    "export_lights": false,
    "export_extras": false,
    "export_use_gltfpack": false,
    "export_draco_mesh_compression_enable": false,
    "export_meshopt_compression_enable": false,
    "export_use_ktx_compression": false,
    "will_save_settings": false,
    "export_loglevel": 30
  }
}
```

Invoke the exporter directly:

```python
result = bpy.ops.export_scene.gltf(
    'EXEC_DEFAULT',
    filepath=output_path,
    check_existing=False,
    **validated_options
)
```

The exporter script should inspect:

```python
bpy.ops.export_scene.gltf.get_rna_type().properties
```

Validate configured properties and enum values before invoking the operator. Fail clearly if a required property is unavailable. Explicitly report unsupported optional properties on other Blender installations.

This prevents silent partial exports caused by version drift.

#### Important export decisions

| Setting | Reason |
|---|---|
| `GLB` | Single reusable file containing geometry and supported textures |
| `use_selection: false` | Includes unselected objects |
| `use_visible: false` | Avoids limiting export to currently visible objects |
| `use_renderable: false` | Avoids filtering objects by render visibility |
| `use_active_scene: false` | Exports all Blender scenes |
| `export_materials: EXPORT` | Exports supported materials |
| `export_image_format: AUTO` | Preserves supported formats and converts others |
| `export_apply: true` | Includes evaluated modifier geometry |
| `export_current_frame: true` | Uses the saved current frame for static inspection |
| `export_animations: false` | Avoids unnecessary animation data |
| `export_lights: false` | Maintains consistent viewer lighting |
| `export_cameras: false` | Uses the application's framing camera |
| Compression disabled | Avoids extra decoder and conversion requirements |

Blender's exporter documents limitations around material conversion and supported shader arrangements. [Blender 5.3 glTF documentation](https://docs.blender.org/manual/en/5.3/addons/scene_gltf2.html)

### 6.5 Multi-object and multi-scene handling

This requires explicit implementation on both sides of the conversion boundary.

The installed exporter iterates `bpy.data.scenes` when `use_active_scene` is false. The resulting GLB may therefore contain several glTF scenes.

Three.js commonly displays just `gltf.scene`, which would omit additional exported scenes.

For converted `.blend` models:

1. Load all entries in `gltf.scenes`.
2. Attach their renderable contents beneath one application-owned root group.
3. Preserve each scene's existing transforms.
4. Avoid creating duplicate renderable instances of shared Blender objects where the fixture tests establish an unambiguous shared identity.
5. Report overlapping or ambiguous multi-scene content when necessary.

For native `.gltf` and `.glb`, honor the format's default scene, falling back to the first available scene.

**Proposed interpretation of the specification:** a `.blend` opens as a combined inspection of all exportable scene geometry. Separate Blender scenes may overlap when their authors used identical coordinates. The viewer should preserve those coordinates.

Objects unattached to any Blender scene, simulation behavior, unsupported procedural geometry and Blender-specific rendering effects cannot reliably be represented by a conventional GLB. These cases require diagnostics.

### 6.6 Packed and external textures

Inspect image datablocks after opening the source.

For each image relevant to an exported material:

1. Determine its image source type.
2. Check `packed_file` and `packed_files`.
3. Accept packed resources without requiring their original external path.
4. Resolve external paths using:

```python
bpy.path.abspath(
    image.filepath,
    library=image.library
)
```

5. Normalize the resolved path.
6. Check existence and readability.
7. Record external dependency metadata.
8. Emit actionable warnings for missing or unsupported resources.

Do not unpack packed textures into the user's project.

Differentiate:

| Resource | Behavior |
|---|---|
| Packed PNG/JPEG | Export embedded in GLB |
| Valid relative texture | Resolve through Blender and embed |
| Absolute external texture | Resolve through Blender subject to trust policy |
| Missing external texture | Warn and attempt geometry export |
| Image belonging to a linked library | Resolve relative to that library |
| Generated image | Let Blender export supported content |
| UDIM/tiled image | Inspect relevant tiles and report limitations |
| Image sequence/movie | Warn about static conversion limitations |
| Unused image datablock | Avoid creating misleading scene warnings |

Missing images should not automatically prevent the user from inspecting otherwise valid geometry.

### 6.7 Material diagnostics

Inspect materials assigned to exported objects, including relevant nested node groups.

Record potential limitations for:

- Missing image references on connected image texture nodes.
- Missing external resources.
- Unsupported connected procedural shader arrangements.
- Unsupported volume or displacement behavior.
- Unsupported custom shader nodes.
- Missing linked libraries.
- Conversion-related material errors from Blender itself.

Avoid treating every nontrivial node graph as an error. Prefer exporter diagnostics and targeted preflight checks.

**Fidelity limitation:** GLB cannot reproduce arbitrary Cycles or EEVEE shader graphs exactly. Automatic texture baking would substantially increase implementation complexity and conversion time, so it is deferred from v1.

The installed exporter also explicitly warns that applying modifiers prevents shape-key export. Prioritize evaluated static geometry for v1 and test posed and shape-key-heavy assets separately.

### 6.8 Structured conversion report

Python writes a versioned UTF-8 JSON report into the conversion workspace.

```json
{
  "schemaVersion": 1,
  "success": true,
  "blenderVersion": "5.3.0",
  "gltfExporterVersion": "5.3.43",
  "exporterRevision": 1,
  "durationMs": 1842,
  "statistics": {
    "sceneCount": 1,
    "objectCount": 24,
    "meshCount": 18,
    "materialCount": 6,
    "packedImageCount": 4,
    "externalImageCount": 3
  },
  "dependencies": [
    {
      "path": "E:\\Models\\Textures\\paint.png",
      "exists": true,
      "size": 284192,
      "mtimeNs": "1797900000000000000"
    }
  ],
  "issues": [
    {
      "severity": "warning",
      "source": "blender",
      "code": "MISSING_TEXTURE",
      "message": "Texture file could not be found.",
      "resource": "Textures/wheel_normal.png",
      "detail": "Referenced by material Wheel Rubber."
    }
  ]
}
```

Statistics are diagnostic information. They do not guarantee that every Blender object has an equivalent glTF object.

Full dependency paths remain private to the main process. Renderer diagnostics receive sanitized display names where appropriate.

### 6.9 Capturing Blender output

The installed exporter uses named Python loggers and routes ordinary warnings to stdout and errors to stderr.

Capture both streams.

Use three complementary reporting mechanisms:

1. Python preflight issues.
2. Python logging handlers attached to the exporter loggers.
3. Main-process parsing of Blender stdout and stderr.

The main process must:

- Consume both output streams continuously.
- Handle partial lines across chunks.
- Recognize `WARNING`, `ERROR`, `CRITICAL` and Blender-specific fatal messages.
- Retain unexplained stderr as a diagnostic.
- Ignore recognized harmless startup chatter.
- Deduplicate repeated messages.
- Bound retained log data.
- Preserve meaningful stderr even when conversion succeeds.
- Generate a fallback error when Blender crashes without writing JSON.

A warning does not invalidate an otherwise usable GLB.

### 6.10 Output validation

A conversion counts as successful only when:

- The process exits successfully.
- The report exists and passes schema validation.
- The report declares success.
- Blender's export operator returned `FINISHED`.
- The GLB exists and is readable.
- The GLB header contains the correct magic, version and declared length.
- The JSON chunk is valid.
- The exported GLB contains no unexpected external resource references.

If no renderable geometry exists, show an explicit scene issue instead of silently displaying an unexplained blank viewport.

### 6.11 Timeout and cancellation

Proposed initial limits:

| Limit | Value |
|---|---:|
| Blender version probe | 10 seconds |
| Export timeout | 5 minutes |
| Concurrent Blender exports | 1 |
| Pending model requests | Latest request only |
| Retained log data | 1 MiB per process |
| Visible diagnostic entries | 200, with overflow summary |

Keep these values in `shared/limits.json`.

Cancellation behavior:

- Cancel pending jobs immediately.
- Stop the Blender process owned by the replaced request.
- On Windows, terminate its child process tree through a bounded, application-owned process cleanup mechanism such as `taskkill.exe /PID <pid> /T /F`, invoked directly without a shell.
- Wait for process closure before deleting temporary output.
- Never terminate unrelated Blender instances.
- Never publish cancelled conversion output.
- Remove partial files or schedule cleanup on next launch.

An Electron crash can leave an external process running. Track this as a known Windows process-management risk and evaluate Job Objects if orphaned processes prove to be a real problem.

---

## 7. Frontend and viewport design

### 7.1 Proposed layout

```text
┌─────────────────────────────────────────────────────────────────────┐
│ Blender Viewer      [ Open Folder ] [ Refresh ]       [ Blender… ]  │
├──────────────────────┬──────────────────────────────────────────────┤
│ E:\Models            │                                              │
│                      │                           ┌────────────────┐ │
│ ▾ Vehicles           │                           │ ✓ No issues  ▾ │ │
│   ▾ Sports Cars      │                           └────────────────┘ │
│     coupe.blend      │                                              │
│   ▸ Trucks           │                                              │
│ ▾ Buildings          │                                              │
│   apartment.glb      │               3D VIEWPORT                    │
│   garage.gltf        │                                              │
│ ▸ Props              │                                              │
│                      │                                              │
│                      │                                              │
│                      │                                              │
│                      │                                              │
│                      │ [ Reset View ]                 [ Close ]     │
└──────────────────────┴──────────────────────────────────────────────┘
                       ↔
                  Resizable split
```

Visual direction:

- Restrained charcoal application chrome.
- Mid-dark neutral viewport background.
- Clear active-file highlighting.
- Compact folder hierarchy.
- Native-feeling Windows controls.
- Consistent focus indicators.
- Minimal overlays.
- No material editor or lighting panels.

### 7.2 Split pane

Implement with CSS Grid and a draggable separator.

Suggested initial sizing:

| Property | Value |
|---|---:|
| Initial window | 1440 × 900 |
| Minimum window | 840 × 540 |
| Initial sidebar | 280 px |
| Minimum sidebar | 180 px |
| Maximum sidebar | 50% of available width |
| Separator interaction width | 8 px |
| Minimum usable viewport | 360 px |

The separator supports:

- Pointer capture while dragging.
- Keyboard resizing.
- Double-click reset.
- Visible hover and focus states.
- `role="separator"` and appropriate ARIA values.
- Recalculation when the application window changes size.

Use a `ResizeObserver` on the viewport container to update the canvas and camera aspect ratio.

### 7.3 Native folder picker

The main process opens:

```ts
dialog.showOpenDialog(window, {
  properties: ['openDirectory']
});
```

After selection:

1. Validate and canonicalize the folder.
2. Begin an asynchronous scan.
3. Build the filtered tree.
4. Register model IDs.
5. Replace the previous root atomically.
6. Persist the successful selection.
7. Display the resulting folder hierarchy.

Cancelling the picker leaves the existing root and scene unchanged.

### 7.4 Recursive folder scanning

Use `fs.promises.opendir()` or asynchronous `readdir()` with directory entries.

Conceptual algorithm:

```text
scan(directory):
    entries = read directory asynchronously
    children = []

    for each entry:
        if supported model file:
            add file

        if safe child directory:
            subtree = scan(child)

            if subtree contains supported files:
                add subtree

    sort folders before files
    return children
```

Requirements:

- Case-insensitive extension matching.
- Match exactly `.blend`, `.glb`, `.gltf`.
- Exclude `.blend1`, `.blend2` and unrelated backup files.
- Hide directories with no supported descendants.
- Use bounded filesystem concurrency.
- Skip junctions and symlink loops.
- Sort naturally and predictably.
- Continue through inaccessible child folders where possible.
- Surface scan warnings separately from model issues.
- Cancel outdated scans when another root is chosen.

The root itself remains visible even when it contains no models, accompanied by a clear empty state.

### 7.5 Folder tree behavior

- Expand and collapse directories.
- Single-click models to load.
- Highlight the active selection immediately.
- Preserve expansion state during refresh where paths still exist.
- Render expanded branches only.
- Support keyboard navigation using the standard tree interaction pattern.
- Show full filenames through accessible labels and tooltips when truncated.

Avoid introducing virtualization until profiling demonstrates that it is necessary.

A manual Refresh action handles filesystem changes in v1 without an expensive recursive watcher.

### 7.6 Error accordion

The accordion is permanently anchored in the viewport's top-right corner.

#### Clean state

```text
┌──────────────────┐
│ ✓ No issues    ▾ │
└──────────────────┘
```

#### Issues present

```text
┌──────────────────────────────────────┐
│ ⚠ 2 issues                         ▴ │
├──────────────────────────────────────┤
│ Warning                              │
│ Missing texture                      │
│ Textures/wheel_normal.png            │
│                                      │
│ Warning                              │
│ Unsupported procedural material      │
│ Material: Metallic Paint             │
└──────────────────────────────────────┘
```

Behavior:

- Exactly `No issues` when the issue count is zero.
- `1 issue` for a single issue.
- `N issues` for multiple issues.
- Collapsed by default for successful loads.
- Automatically expand on a fatal loading failure.
- Show errors before warnings.
- Scroll long issue lists.
- Render all diagnostic content through safe text nodes.
- Use an accessible disclosure button with `aria-expanded`.
- Communicate severity through text and icons alongside color.
- Reset both the issue list and expansion state on scene changes.
- Restore cached conversion warnings when a previously converted model is reopened.

The accordion remains above the loading overlay.

### 7.7 Loading overlay

Display an indeterminate, stage-aware loading indicator.

```text
Checking cached model…
Converting with Blender…
Loading model…
Preparing viewport…
```

Include the selected filename.

Do not show invented completion percentages when Blender cannot provide reliable progress.

For a fatal conversion failure, dismiss the spinner, leave the viewport in a clear failed state and expose the error through the accordion.

---

## 8. Three.js viewport

### 8.1 Scene composition

Create one persistent viewport containing:

```text
THREE.Scene
├── Neutral lighting group
├── Application model root
│   └── Current loaded model
└── Application perspective camera
```

Create the following once per application window:

- `WebGLRenderer`
- `PerspectiveCamera`
- `OrbitControls`
- Lighting rig
- Render scheduler
- Resize observer

Reuse them when models change.

### 8.2 Renderer configuration

Proposed defaults:

- Antialiasing enabled.
- Opaque neutral background.
- sRGB output color space.
- No shadow maps.
- No HDRI.
- No postprocessing pipeline.
- Device pixel ratio capped at 2 initially.
- Perspective camera with an approximately 45° vertical field of view.

Maintain `GLTFLoader`'s texture color-space interpretation. Avoid applying blanket sRGB conversion to normal maps, roughness maps or other non-color textures.

### 8.3 Neutral lighting

Use:

- One neutral hemisphere light for broad illumination.
- One soft directional key light.
- One weaker opposite directional fill light.

Keep the lights white or nearly neutral.

Ignore imported scene lights and cameras during viewport presentation.

The objective is a consistent inspection environment with visible shape and material detail. Highly metallic surfaces may appear less realistic without environment reflections. That is an accepted v1 trade-off given the explicit lighting scope.

### 8.4 Orbit controls

Use the official Three.js addon.

```ts
import { OrbitControls } from
  'three/addons/controls/OrbitControls.js';
```

Default interactions:

| Input | Action |
|---|---|
| Left drag | Orbit |
| Right drag | Pan |
| Middle drag | Dolly |
| Mouse wheel | Zoom |
| Reset View button | Restore framing |
| Keyboard-accessible reset | Restore framing |

Avoid automatic rotation.

Use damping only when appropriate for the user's reduced-motion preference.

### 8.5 Bounding-box auto-framing

After loading:

1. Update all world matrices.
2. Compute a world-space bounding box for renderable geometry.
3. Obtain the center and bounding sphere.
4. Calculate the horizontal field of view from the viewport aspect ratio.
5. Use the smaller horizontal or vertical half-angle.
6. Position the camera using a padded sphere fit.
7. Set `OrbitControls.target` to the bounds center.
8. Derive clipping planes and zoom limits from model scale.

Core calculation:

```ts
const verticalHalfAngle =
  THREE.MathUtils.degToRad(camera.fov) / 2;

const horizontalHalfAngle =
  Math.atan(
    Math.tan(verticalHalfAngle) * camera.aspect
  );

const limitingAngle =
  Math.min(verticalHalfAngle, horizontalHalfAngle);

const distance =
  framingMargin * sphere.radius /
  Math.sin(limitingAngle);
```

Use a configurable initial framing margin around `1.15`.

Handle:

- Empty bounding boxes.
- Zero-radius geometry.
- Extremely small or large models.
- Models far from the origin.
- Narrow viewport aspect ratios.
- Skinned or deformed geometry requiring updated bounds.

Keep original model transforms intact. A presentation-level parent offset can reduce precision problems for unusually distant coordinates.

Store the resulting camera state for Reset View.

### 8.6 Loader behavior

Use one `THREE.LoadingManager` and `GLTFLoader` per model-loading operation.

Bind:

- `LoadingManager.onError`
- Loader rejection handling
- Session-aware resource URL validation
- Request cancellation
- Missing-resource diagnostics

The Three.js loading manager supports aborting participating loaders, although some operations may already be decoding or parsing. [LoadingManager documentation](https://threejs.org/docs/pages/LoadingManager.html)

Native loading should support:

- Standard glTF JSON and binary.
- External buffers.
- Embedded textures.
- External PNG, JPEG and WebP images.
- Supported glTF material extensions already handled by the loader.

Handle unsupported compression extensions through explicit diagnostics. Draco, Meshopt and KTX2 decoder support can be evaluated separately if real project assets need them. The Blender exporter configuration avoids generating such compressed output.

### 8.7 Render scheduling

Prefer render-on-demand for this static model viewer.

Request a frame when:

- A model attaches.
- Camera controls change.
- Damping is still moving the camera.
- The window or splitter changes size.
- The camera resets.
- A WebGL context is restored.

Stop scheduling frames when the viewport is stationary.

This avoids unnecessary continuous GPU usage while the application is idle. Profile actual usage and interaction smoothness before applying further optimizations.

### 8.8 Resource disposal

When a model is replaced:

1. Remove its root group from the scene.
2. Traverse all owned scene resources.
3. Dispose of geometries.
4. Dispose of materials, including material arrays.
5. Dispose of unique textures referenced by materials and uniforms.
6. Close owned `ImageBitmap` objects where applicable.
7. Dispose of owned skeleton resources.
8. Revoke owned object URLs.
9. Release asset session permissions.
10. Clear references retained by the previous loader and coordinator.

Use sets to avoid double-disposing resources shared between meshes.

The persistent renderer, controls and application lights remain available.

On application shutdown, additionally dispose of controls, renderer, observers and registered event listeners.

Three.js explicitly calls out the need for special disposal handling of image bitmaps loaded through `GLTFLoader`. [GLTFLoader documentation](https://threejs.org/docs/pages/GLTFLoader.html)

### 8.9 Context loss

Listen for WebGL context loss and restoration.

- Pause rendering.
- Display an actionable issue.
- Reinitialize rendering resources after restoration.
- Reload the current model through the existing coordinator if needed.

Avoid presenting a permanently blank viewport after a GPU reset.

---

## 9. Cancellation and stale-load prevention

This is a core responsibility of `scene-coordinator.ts`.

### 9.1 Request lifecycle

```mermaid
sequenceDiagram
    participant User
    participant UI
    participant Main
    participant Blender
    participant Loader

    User->>UI: Select A.blend
    UI->>Main: prepareModel(A, request 1)
    Main->>Blender: Start export

    User->>UI: Select B.glb
    UI->>Main: cancelLoad(request 1)
    Main->>Blender: Terminate owned export
    UI->>Main: prepareModel(B, request 2)
    Main-->>UI: Authorized asset URL
    UI->>Loader: Load B.glb
    Loader-->>UI: Parsed scene B
    UI->>UI: Verify request 2 is current
    UI->>UI: Attach scene B

    Blender-->>Main: Late exit for request 1
    Main->>Main: Cleanup without publishing
```

### 9.2 Coordinator rules

On every model selection:

1. Increment the scene generation.
2. Mark the new file active.
3. Abort previous renderer fetches.
4. Cancel previous main-process preparation.
5. Revoke previous asset permissions.
6. Dispose of previous scene resources.
7. Reset the issue accordion.
8. Display the loading overlay.
9. Prepare the selected model.
10. Load its GLB or glTF.
11. Confirm the generation is still current.
12. Attach and frame the model.
13. Publish issues.
14. Dismiss the loading overlay.

Check generation ownership after every asynchronous boundary.

If a stale loader finishes parsing, immediately dispose of its returned scene. Never attach it or publish its errors to the new scene.

Cancellation should remain silent during intentional model switches.

---

## 10. Persistence and disk caching

### 10.1 Settings location

Store versioned settings in:

```text
app.getPath('userData')\settings.json
```

Typical Windows location:

```text
%APPDATA%\Blender Viewer\settings.json
```

Proposed settings:

```json
{
  "schemaVersion": 1,
  "lastRootDirectory": "E:\\Models",
  "blenderExecutableOverride": null,
  "sidebarWidth": 280
}
```

Persisting sidebar width is a small usability addition beyond the two required settings.

Use:

- Schema validation.
- Defaults for missing fields.
- Explicit migrations when the schema changes.
- Atomic settings updates.
- Serialized writes.
- Debounced splitter persistence.
- Recovery from malformed JSON.

If the remembered root no longer exists, show the empty state with a nonblocking message and allow the user to choose another directory.

### 10.2 Cache location

Keep large conversion artifacts out of roaming Windows settings.

```text
%LOCALAPPDATA%\Blender Viewer\Cache\v1\
├── entries\
│   ├── 4a\
│   │   └── 4a83...\
│   │       ├── scene.glb
│   │       └── manifest.json
│   └── b9\
│       └── b911...\
│           ├── scene.glb
│           └── manifest.json
└── temporary\
    └── <request-uuid>\
        ├── scene.glb
        └── report.json
```

Use application-generated paths exclusively.

Never write conversion files alongside the original model.

### 10.3 Cache key

Use Node's built-in SHA-256 implementation over a deterministic serialized identity.

```ts
interface CacheIdentity {
  canonicalSourcePath: string;
  sourceMtimeNs: string;
  sourceSize: string;
  blenderVersion: string;
  gltfExporterVersion: string;
  exporterRevision: number;
  exporterSettingsHash: string;
  exporterScriptHash: string;
}
```

Conceptually:

```text
cacheKey = SHA256(canonicalJSON(cacheIdentity))
```

Normalize Windows paths consistently and use high-resolution timestamps where available. Represent large timestamp and size values as strings when serialized.

The key invalidates conversion results when:

- The source path changes.
- The source modification time changes.
- The source file size changes.
- Blender changes.
- The glTF exporter changes.
- Application exporter logic changes.
- Export settings change.

### 10.4 External dependency invalidation

A `.blend` file may remain unchanged while an external PNG or linked library changes.

Checking the `.blend` timestamp alone would return outdated textures.

Store external dependency fingerprints in `manifest.json`.

```json
{
  "schemaVersion": 1,
  "cacheKey": "4a83...",
  "createdAt": "2026-12-22T14:00:00Z",
  "lastAccessedAt": "2026-12-22T14:05:00Z",
  "outputSize": 7412056,
  "dependencies": [
    {
      "path": "E:\\Models\\Textures\\paint.png",
      "exists": true,
      "size": 284192,
      "mtimeNs": "1797900000000000000"
    }
  ],
  "issues": []
}
```

On a cache lookup:

1. Compute the source cache identity.
2. Locate the manifest and GLB.
3. Validate cache schema and GLB structure.
4. Check external dependency existence, timestamp and size.
5. Invalidate if a previously missing dependency now exists.
6. Restore cached conversion issues on a successful hit.

Packed textures require no independent external fingerprint.

### 10.5 Atomic cache publication

```text
Cache lookup
    │
    ├── Valid hit ────────────────► Serve cached GLB
    │
    └── Miss
         │
         ▼
    Create unique temporary directory
         │
         ▼
    Run Blender
         │
         ▼
    Validate GLB and report
         │
         ▼
    Recheck source identity
         │
         ▼
    Write manifest
         │
         ▼
    Rename completed directory
         │
         ▼
    Register asset session
```

Use the same volume for staging and final cache directories.

Handle Windows rename contention with bounded retries.

When invalidating an existing entry, preserve any currently leased version until its renderer session releases it. Use a replacement generation when the immutable entry cannot safely be replaced immediately.

Never publish a cache entry when:

- Conversion was cancelled.
- The user selected another root and the request is invalid.
- Blender failed.
- The source changed during export.
- Output validation failed.
- The manifest could not be written successfully.

### 10.6 Concurrency

- Request a single Electron application instance.
- Maintain an in-flight map keyed by conversion identity.
- Reuse existing work when multiple valid consumers request the same conversion.
- Cancel conversion when no consumers remain.
- Allow one Blender subprocess at a time initially.
- Keep at most the latest pending selection.
- Protect cache files currently leased to the renderer.

### 10.7 Eviction and cleanup

Proposed initial policy:

| Setting | Default |
|---|---:|
| Maximum cache size | 5 GiB |
| Cleanup target | 4 GiB |
| Maximum unused age | 30 days |
| Abandoned temporary directory age | 24 hours |

Use least-recently-used eviction, excluding active entries.

Run lightweight cleanup after startup and after successful conversions. Avoid blocking model interaction while traversing the cache.

These values are proposed defaults and should be tuned against actual model libraries.

### 10.8 Cache failure handling

| Failure | Response |
|---|---|
| Corrupt manifest | Treat as cache miss |
| Corrupt GLB | Reconvert once |
| Insufficient disk space | Attempt safe cleanup, then show actionable error |
| Cache directory unavailable | Attempt temporary uncached conversion |
| Missing external texture | Export usable geometry and preserve warning |
| Cancelled export | Discard staging directory |
| Antivirus temporarily locks file | Bounded retry |
| Application previously crashed | Clean abandoned staging directories |

Cache maintenance must never delete files outside the application's validated cache root.

---

## 11. Workstreams and implementation ownership

Follow the project's defined backend/frontend division.

- **Opus** owns backend implementation and data contracts.
- **Astra** owns everything visible in the application.
- **Codex** reviews substantial or complex backend changes.
- **Codex and Astra** run at medium reasoning effort.
- Opus provides the frontend brief through `docs/FRONTEND_BRIEF.md`.
- Astra records backend requirements in `docs/BACKEND_REQUESTS.md`.
- Opus checks that file before resuming backend work.

No implementation agents need to start until the shared contracts are approved.

### Phase 0 — Foundation and contracts

**Owner:** Opus  
**Review:** Codex

Files:

```text
package.json
package-lock.json
electron.vite.config.ts
electron-builder.yml
tsconfig*.json
vitest.config.ts
.gitignore
src/shared/*
docs/ARCHITECTURE.md
docs/FRONTEND_BRIEF.md
docs/BACKEND_REQUESTS.md
```

Tasks:

- Confirm dependency selections.
- Establish build and test commands.
- Lock IPC contracts.
- Lock issue and resource schemas.
- Define model lifecycle events.
- Define mock API responses for Astra.
- Document proposed limits and trust boundaries.

**Completion gate:** The renderer can be implemented against typed mock data without waiting for Blender or filesystem services.

---

### Parallel workstreams

| Stream | Owner | Exclusive file ownership |
|---|---|---|
| A — Desktop foundation | Opus | `src/main/index.ts`, `application.ts`, `window.ts`, `ipc.ts`, `src/preload/*` |
| B — Filesystem and settings | Opus | `src/main/filesystem/*`, `src/main/settings/*` |
| C — Asset serving | Opus | `src/main/assets/*` |
| D — Blender conversion | Opus | `src/main/blender/*`, `resources/blender/*` |
| E — Model orchestration and cache | Opus | `src/main/models/*`, `src/main/cache/*` |
| F — Application layout and tree | Astra | Renderer entry files, `ui/toolbar.ts`, `ui/split-pane.ts`, `ui/folder-tree.ts`, corresponding CSS |
| G — Viewport | Astra | `src/renderer/viewport/*` |
| H — Scene state and diagnostics | Astra | `src/renderer/state/*`, issue accordion, loading overlay, empty state, viewport CSS |
| I — Verification | Respective owners | Tests corresponding to their modules |
| J — Backend review | Codex | Review findings and verification, without overlapping implementation ownership |

### Workstream A — Electron foundation

Deliver:

- Secure BrowserWindow.
- Development and production application loading.
- Typed preload bridge.
- Native dialogs.
- IPC runtime validation.
- Controlled application shutdown.

### Workstream B — Filesystem and settings

Deliver:

- Recursive pruned folder tree.
- Root registry.
- Windows path validation.
- Persistent settings.
- Safe settings recovery.

### Workstream C — Asset serving

Deliver:

- Application protocol.
- Asset session registry.
- Relative glTF reference inspection.
- Secure streaming responses.
- Resource revocation.
- Traversal and CORS tests.

### Workstream D — Blender conversion

Deliver:

- Automatic detection.
- Override validation.
- Python conversion script.
- Structured reports.
- Texture and material diagnostics.
- Process cancellation and timeout.
- Real Blender smoke fixtures.

### Workstream E — Model orchestration and cache

Deliver:

- Provider selection.
- Native resource preparation.
- Conversion scheduling.
- Cache identity and manifests.
- Atomic publication.
- Eviction and active leases.
- Cancellation integration.

### Workstream F — UI shell

Deliver:

- Two-pane layout.
- Native folder picker integration through preload.
- Accessible folder tree.
- Active file highlighting.
- Keyboard-resizable separator.
- Blender path selection action.

### Workstream G — 3D viewport

Deliver:

- Three.js renderer.
- Native GLB/glTF loading.
- OrbitControls.
- Neutral lighting.
- Multi-scene composition.
- Auto-framing.
- Reset View.
- Resource cleanup and context recovery.

### Workstream H — Scene coordination

Deliver:

- Lifecycle state machine.
- Request generation handling.
- Loading feedback.
- Error accordion.
- Issue deduplication.
- Stale completion disposal.
- Scene closure and retry behavior.

### Dependency graph

```mermaid
flowchart TD
    P0[Phase 0: Shared contracts]

    P0 --> A[Electron foundation]
    P0 --> B[Filesystem and settings]
    P0 --> C[Asset protocol]
    P0 --> D[Blender exporter]
    P0 --> E[Cache and providers]
    P0 --> F[UI shell]
    P0 --> G[Viewport]
    P0 --> H[Scene coordinator]

    B --> E
    C --> E
    D --> E

    A --> I[Integration]
    E --> I
    F --> I
    G --> I
    H --> I

    I --> R[Codex backend review]
    R --> V[Verification and packaging]
```

### Integration milestones

| Milestone | Version | Acceptance target |
|---|---|---|
| Foundation | `0.1.0` | Secure Electron shell and typed bridge |
| Native viewer | `0.2.0` | Browse folders and load GLB/glTF |
| Blender support | `0.3.0` | Convert and display real multi-object `.blend` files |
| Diagnostics and cache | `0.4.0` | Persistent warnings, cache hits and invalidation |
| Release candidate | `0.9.0` | Cancellation, accessibility and packaging verified |
| Release | `1.0.0` | All v1 acceptance checks pass |

Update the application version, changelog, architecture and technical debt documentation alongside each relevant milestone.

---

## 12. Testing and verification plan

### 12.1 Unit tests

#### Filesystem

- Empty folders are hidden.
- Nested supported files retain all required ancestor directories.
- Case-insensitive extensions work.
- `.blend1` backups are excluded.
- Unreadable directories do not crash scanning.
- Junction loops are skipped.
- Scans can be replaced without publishing stale results.
- Natural sorting is deterministic.

#### Path security

- Valid child paths succeed.
- Valid sibling references inside the root succeed.
- Parent traversal outside the root fails.
- Encoded traversal fails.
- Double-encoded separator tricks fail.
- Drive changes fail.
- UNC and device paths fail.
- Alternate data streams fail.
- Junction escapes fail.
- Prefix-collision directories fail.
- Revoked tokens fail.
- Unlisted files fail.
- Cross-window asset sessions fail.

#### Cache

- Identical inputs produce an identical key.
- Source path changes invalidate the key.
- Modification time changes invalidate the key.
- Source size changes invalidate the key.
- Exporter changes invalidate the key.
- External texture replacement invalidates the entry.
- Restoring a missing image invalidates the entry.
- Incomplete staging artifacts never become valid hits.
- Eviction preserves active leases.

#### Diagnostics

- Ordinary Blender startup messages are ignored.
- Exporter warnings on stdout are captured.
- Errors on stderr are captured.
- Partial output lines are reconstructed.
- Duplicate warnings are collapsed.
- Missing or malformed reports produce useful errors.
- Cancellation produces no scene error.
- Cached diagnostics survive reopening.

#### Frontend state

- Selecting a new model resets diagnostics.
- No issues displays the exact required text.
- Warning count uses correct singular and plural wording.
- A stale completion cannot replace the current scene.
- A stale failure cannot overwrite current diagnostics.
- Closing the scene releases owned resources.
- Loading state always terminates on success or failure.

#### Viewport mathematics

- Cube fits a landscape viewport.
- Tall geometry fits a portrait viewport.
- Extremely small models remain visible.
- Extremely large models remain visible.
- Off-center geometry frames correctly.
- Empty geometry produces a controlled issue.
- Shared materials and textures dispose only once.

### 12.2 Real Blender 5.3 integration tests

The installed Blender makes a genuine integration suite feasible.

Use:

```text
C:\Program Files\Blender Foundation\Blender 5.3\blender.exe
```

Run `generate_blender_fixtures.py` through Blender to create reproducible temporary fixtures.

| Fixture | Expected result |
|---|---|
| Single cube | Valid GLB, correct bounds |
| Multiple objects | All expected objects included |
| Unselected objects | Included |
| Hidden mesh | Included where exporter supports it |
| Nested collections | Geometry retained |
| Multiple scenes | All expected scene content available |
| Packed checker texture | Texture embedded |
| Relative external texture | Texture found and embedded |
| Missing external image | Warning plus usable geometry where possible |
| Linked library | Linked geometry included when available |
| Missing linked library | Actionable warning or error |
| Modifier stack | Evaluated geometry represented |
| UV-mapped mesh | UV accessor present |
| Posed armature | Static pose assessed against reference |
| Procedural material | Limitation reported when applicable |
| Unicode and spaces in path | Successful conversion |
| Invalid `.blend` | Structured failure |
| Geometry-only scene | Successful untextured rendering |
| Empty scene | Clear empty-geometry diagnostic |

Validate generated GLBs by reading the GLB header and JSON chunk directly using Node built-ins.

Check:

- Scene count.
- Expected object and mesh names.
- Mesh primitives.
- UV accessors.
- Material references.
- Image buffer views.
- Absence of unexpected external references.
- Correct handling of warnings.
- Original `.blend` contents and modification time remain unchanged.

A successful Blender process exit alone is insufficient evidence of a correct conversion.

### 12.3 Cache integration tests

Run this sequence against a real generated `.blend`.

1. Open model.
2. Verify Blender launches.
3. Verify GLB and manifest publication.
4. Reopen unchanged model.
5. Verify Blender does not launch.
6. Modify the source.
7. Verify reconversion.
8. Modify only an external texture.
9. Verify reconversion.
10. Delete a texture.
11. Verify missing-texture warning.
12. Restore the texture.
13. Verify warning disappears after reconversion.

### 12.4 Cancellation integration tests

Test:

- Rapidly alternate between ten models.
- Select a native GLB during a slow Blender conversion.
- Cancel while Blender is starting.
- Cancel after export but before cache publication.
- Replace the root while scanning.
- Close the window during export.
- Simulate a hung subprocess.
- Verify no unrelated Blender instance is terminated.
- Verify final selection always wins.
- Verify temporary artifacts are cleaned.

Use controlled process fixtures for deterministic timeout tests and a real Blender cancellation smoke test.

### 12.5 Electron integration tests

Use an Electron-based test harness with temporary application data and injected test services.

Verify:

- Production application protocol loads.
- Window has no renderer Node integration.
- `window.viewer` exposes only approved methods.
- Renderer cannot read arbitrary files.
- Relative GLTF resources load through the custom protocol.
- CSP blocks unexpected external resources.
- Revoked sessions stop serving data.
- Native GLB loading succeeds without Blender.
- WebGL creates a functioning rendering context.

This avoids introducing Playwright as a mandatory dependency for the initial implementation. Full automated UI interaction can be reconsidered if manual regression testing becomes expensive.

### 12.6 Manual UI verification checklist

#### Application and navigation

- [ ] Application opens as a standalone Windows window.
- [ ] No browser tab or console window appears.
- [ ] Open Folder launches the native picker.
- [ ] Cancelling preserves the existing root.
- [ ] Selected directory appears in the left pane.
- [ ] Nested empty folders are hidden.
- [ ] Unsupported files are hidden.
- [ ] Tree expansion and collapse work.
- [ ] Selecting a model highlights it immediately.
- [ ] The last root restores after restarting.
- [ ] Dragging the splitter resizes both panes smoothly.
- [ ] Keyboard navigation works.

#### Model rendering

- [ ] Native textured GLB displays correctly.
- [ ] Native GLTF loads relative buffers and images.
- [ ] Packed Blender textures appear.
- [ ] External Blender textures appear.
- [ ] Multi-object files display complete expected geometry.
- [ ] Multi-scene files follow the documented combined-scene behavior.
- [ ] Orbit, pan and zoom work.
- [ ] Reset View restores framing.
- [ ] Large and small models frame comfortably.
- [ ] Window resizing does not distort the model.
- [ ] Lighting remains neutral and consistent.

#### Diagnostics

- [ ] Clean scene displays `No issues`.
- [ ] One issue displays `1 issue`.
- [ ] Multiple issues show the correct count.
- [ ] Accordion expands and collapses.
- [ ] Missing texture identifies the affected resource.
- [ ] Conversion and loading failures remain readable.
- [ ] Changing models clears previous issues.
- [ ] Cached models restore relevant conversion warnings.
- [ ] Closing a scene clears issues.

#### Responsiveness and cleanup

- [ ] Loading overlay appears during conversion.
- [ ] Existing UI remains responsive.
- [ ] Rapid selections always display the newest selection.
- [ ] Cancelled jobs do not generate false errors.
- [ ] Blender is not relaunched for valid cache hits.
- [ ] Closing the app terminates active conversion work.
- [ ] Repeated model switching does not produce continuously increasing GPU resource counts.

#### Packaging

- [ ] Installed application launches outside the development directory.
- [ ] Packaged Python exporter is accessible.
- [ ] Automatic Blender detection works.
- [ ] Manual Blender override persists.
- [ ] Application continues to support native files without Blender.
- [ ] No project source directory is required at runtime.

### 12.7 Performance profiling

Establish measurements before optimizing.

Measure:

- Cold application startup.
- Directory scan duration.
- First conversion duration.
- Cached preparation duration.
- GLB parsing time.
- Time to first rendered frame.
- Renderer and Blender peak memory.
- Idle CPU and GPU utilization.
- Resource counts during repeated switching.

Use `renderer.info.memory`, Electron process metrics and Windows Task Manager.

Run repeated switching tests across approximately 100 load cycles and check for a stable resource plateau after warm-up. Some Three.js internal resources remain allocated intentionally, so absolute zero is not the expected result.

---

## 13. Key risks and trade-offs

| Risk | Impact | Mitigation |
|---|---|---|
| Blender shader fidelity | High | Preserve supported PBR materials and report unsupported graphs |
| Multi-scene overlap | Medium | Preserve transforms and document combined inspection behavior |
| Missing external textures | High | Preflight paths, structured warnings and dependency invalidation |
| Large `.blend` files | High | Single conversion worker, disk caching, timeout and cancellation |
| Very large GLB parsing | High | Stream delivery, avoid IPC byte copies, monitor memory and enforce format limits |
| Windows path handling | High | Canonical paths, explicit URI validation and Unicode fixtures |
| Junction or symlink escapes | High | Conservative traversal rejection and allowlists |
| Malicious `.blend` files | High | Factory startup, disabled auto-execution, isolated process and documented trust boundary |
| Blender child-process cleanup | Medium | Track owned PIDs, terminate process trees and clean abandoned work |
| Cache corruption | Medium | Atomic publication, schema validation and reconversion |
| External texture modifications | High | Dependency fingerprints |
| WebGL resource leaks | High | Ownership tracking, disposal and repeated-load profiling |
| Unsupported glTF compression | Medium | Explicit diagnostics and evaluate decoder support separately |
| Antivirus file locks | Medium | Bounded retries and staged writes |
| Missing Blender installation | Medium | Automatic detection, manual override and independent native loading |
| Exporter API changes | Medium | Runtime RNA validation, exporter versioning and real smoke tests |
| Electron application size | Medium | Small dependency footprint and no bundled Blender |
| Unsigned Windows installer | Medium | Document SmartScreen behavior and address signing before public distribution |

### 13.1 Important trust boundary for `.blend` files

Electron sandboxing protects the renderer. Blender itself runs as the current Windows user and can resolve external library and image paths while opening a `.blend`.

Disabling script auto-execution reduces risk but does not provide a complete operating-system sandbox.

For v1, document `.blend` conversion as intended for trusted local project files. Reject or flag suspicious external network dependencies where detectable, and avoid deliberately following remote resources.

If untrusted third-party Blender files become a requirement, investigate stronger OS-level process isolation separately.

### 13.2 Large-model limitations

A streamed asset response prevents an extra full-file IPC copy. Three.js may still need the complete underlying model buffer while parsing, alongside decoded image data and GPU allocations.

A relatively small compressed texture can occupy substantial GPU memory after decoding.

The application should report resource exhaustion clearly, support recovery by selecting another model and avoid keeping multiple large scenes resident.

### 13.3 Blender fidelity boundary

The phrase “entire scene as-is” should be treated as a geometry and supported-material fidelity goal.

A GLB-based viewer can reliably target:

- Multiple mesh objects.
- Hierarchies and transforms.
- UV coordinates.
- Supported materials.
- Packed and external textures.
- Evaluated static geometry.

It cannot guarantee identical output for every Blender-specific feature, particularly simulation systems, arbitrary procedural shaders, specialized geometry nodes and render-engine effects.

This is the primary technical limitation to validate early with representative real project assets.

---

## 14. Documentation and maintenance

### `docs/ARCHITECTURE.md`

Maintain:

- Process boundaries.
- Backend capabilities available to the frontend.
- IPC contracts.
- Model provider contracts.
- Asset security policy.
- Conversion lifecycle.
- Cache format and invalidation.
- Adding another model format.

### `docs/FRONTEND_BRIEF.md`

Opus documents:

- Available preload methods.
- Event payloads.
- State transition expectations.
- Sample success and failure responses.
- Asset URL behavior.
- Cancellation and disposal obligations.
- Mock fixtures for parallel frontend implementation.

### `docs/BACKEND_REQUESTS.md`

Astra records backend needs with:

- Request identifier.
- Required capability.
- Proposed contract change.
- Affected frontend behavior.
- Acceptance criteria.
- Status and resolution.

### `docs/TECH_DEBT.md`

Initial deferred topics:

- Advanced material baking.
- Compressed GLTF decoder support.
- Stronger Blender process isolation.
- Windows Job Object integration.
- Very large directory virtualization.
- Automatic filesystem refresh.
- Advanced cache management.
- Expanded automation for UI regression testing.

### `CHANGELOG.md`

Track user-visible improvements, fixes and relevant compatibility changes for each milestone.

---

## 15. Definition of done

Blender Viewer v1 is complete when all of the following are true:

1. A packaged Windows application launches independently of the development environment.
2. The native folder picker opens a directory and remembers it across restarts.
3. The folder tree recursively hides directories without supported model files.
4. Both panes resize correctly.
5. Native GLB and GLTF files load without Blender.
6. Relative GLTF buffers and textures load securely.
7. Blender 5.3 automatically converts real `.blend` files.
8. A manual Blender executable override is supported and persisted.
9. Multi-object Blender fixtures preserve their expected geometry, UVs and supported textures.
10. Converted models use a disk cache with source and external dependency invalidation.
11. The top-right accordion always displays the current scene's issue state.
12. Orbit, pan, zoom, automatic framing and Reset View work reliably.
13. Rapid model switching cannot display a stale scene or stale error.
14. Blender timeouts and failures recover without restarting the application.
15. Repeated loading does not cause unbounded resource growth.
16. Security, unit, integration and real Blender smoke tests pass.
17. Architecture, changelog, verification and technical debt documentation are current.
18. No explicitly excluded v1 functionality has been introduced.

---

## 16. Recommended implementation order

**Start with the shared contracts and a real Blender conversion proof of concept.** That validates the highest-risk assumption before significant interface work is committed.

The recommended sequence is:

1. Establish the typed contracts and dependency approvals.
2. Validate real Blender 5.3 export fidelity using packed, external and multi-object fixtures.
3. Build the secure Electron shell and native GLTF/GLB loading path.
4. Implement the interface and viewport in parallel against the locked contracts.
5. Integrate Blender conversion, cache publication and diagnostics.
6. Complete cancellation, cleanup and security verification.
7. Package and verify the installed Windows application.

This architecture keeps Blender-specific complexity behind a single preparation interface, gives Astra and Opus clear independent ownership, and leaves the application straightforward to extend after v1.

**Verification status:** The specification and installed exporter source were inspected. Actual conversion, rendering, packaging and performance tests remain implementation-phase work. No files or dependencies were changed.