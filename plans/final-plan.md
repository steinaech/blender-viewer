# Blender Viewer — Final Merged Implementation Plan

Merged from independent plans by **Claude Opus** (`plans/claude-plan.md`) and **Codex Astra** (`plans/codex-plan.md`).

## Key Merge Decisions

| Area | Chosen Approach | Rationale |
|---|---|---|
| Language & Build | **Plain JS ESM + JSDoc (`tsc --noEmit --checkJs`)** + import map for Three.js | Minimal dependencies, zero bundler/transpile overhead, fast iteration; avoids `electron-vite` complexity on Node 24. |
| Tests | Built-in **`node:test`** + Python **`unittest`** + real **Blender 5.3** integration suite | Zero extra test framework dependencies. |
| Blender 5.3 Export | **Verified Blender 5.3.43 options** (`use_active_scene: false`, `export_loglevel: 30`, `will_save_settings: false`, compression disabled) + **RNA property validation/filtering** + **job JSON file** + `@@BV_PROGRESS` markers + pure-Python `export_support.py` | Combines Codex's real Blender 5.3.43 inspection (stdout warnings vs stderr errors, multi-scene GLB) with Claude's robust job-file & RNA-safe runner. |
| Multi-scene `.blend` | Export all scenes (`use_active_scene: false`); Three.js attaches all `gltf.scenes` for converted `.blend` (default scene for native `.glb`/`.gltf`) | Ensures "open whatever is in the `.blend` file" without silently dropping secondary scenes. |
| Asset Protocols | `app://bundle/` for app/shared/config/three.js + **`asset://<session-token>/...`** for per-session allowlisted native `.gltf`/`.glb` (preserving relative directory structure) and cached `.glb` | Strongest security boundary: prevents stale-session access, path traversal, and unreferenced file reads while keeping `.gltf` relative URIs working naturally. |
| Lighting & PBR | Procedural **`RoomEnvironment` via `PMREMGenerator`** + neutral hemisphere/directional fill + `NeutralToneMapping` (no external HDRI, no lighting UI) | Neutral, even inspection lighting while preventing metallic PBR materials from rendering black. |
| Cache Location | **`%LOCALAPPDATA%\Blender Viewer\Cache\v1`** (`<key>.glb` + atomic `<key>.json` commit marker) | Keeps large GLB caches out of roaming `%APPDATA%` while using Claude's simple flat key layout + dependency fingerprinting (existence, mtime, size) + LRU eviction protecting active leases. |
| Decoders / CSP | **No Draco/Meshopt/KTX2 WASM decoders in v1**; keep CSP tight (no `wasm-unsafe-eval`); report unsupported compression extensions as clear issues | Blender export disables compression; keeps v1 leaner and CSP stricter. |
| Error Accordion | Always visible top-right, exact **`"No issues"`** when clean (`aria-disabled`), `"1 issue"` / `"N issues"` when issues exist, errors before warnings, auto-expand on fatal load failure, `<details>` for stderr/detail, optional action button (`open-blender-settings`) | Meets spec + accessibility (WCAG high contrast, focus rings, polite live region, keyboard support, reduced-motion damping toggle). |
| Blender Detection | Override → `PATH` → `HKCR\blendfile\shell\open\command` → Program Files / LocalAppData / Steam globs; explicitly rejects `blender-launcher.exe` | Handles standard and non-standard Windows installs reliably. |
| IPC Contract Guard | Sandboxed `preload.cjs` inlines channel names from `src/shared/ipc-channels.json`; unit test verifies exact parity | Preserves `sandbox: true` without adding a preload bundler. |

## Locked Module & File Ownership

### Coordinator (Antigravity — Lightest Tasks)
- `plans/final-plan.md`
- `package.json`, `tsconfig.json`, `.gitignore`
- `config/*.json` (`app.json`, `viewport.json`, `input-actions.json`, `issue-catalog.json`, `blender-detect.json`, `blender-log-filters.json`)
- `resources/blender/exporter-options.json`
- `src/shared/*` (`ipc-channels.json`, `formats.js`, `issue-factory.js`, `contracts.js`)
- `docs/ARCHITECTURE.md`, `docs/TESTING.md`, `README.md`, `CHANGELOG.md`
- Final verification run & integration sign-off

### Claude CLI (Opus — Backend, Blender Pipeline & Main-Process Tests)
- `resources/blender/export_glb.py`
- `resources/blender/export_support.py`
- `src/main/**` (composition root, window, security/hardening, safe-path, protocols, IPC router + validators, settings, root registry, scanner, blender locator/runner/report/conversion service, cache key/glb cache, model resolver, gltf reference inspector, utils, dev-reload)
- `src/preload/preload.cjs`
- `scripts/dev.mjs`
- `tests/helpers/*`
- `tests/unit/shared/*`
- `tests/unit/main/*`
- `tests/python/test_export_support.py`
- `tests/fixtures/build_fixtures.py`
- `tests/integration/blender-conversion.test.js`
- `tests/integration/model-resolver.test.js`

### Codex CLI (Astra — Frontend, UI Shell, Viewport & Renderer Tests)
- `src/renderer/index.html`
- `src/renderer/styles/*` (`tokens.css`, `app.css`)
- `src/renderer/app.js`
- `src/renderer/core/*` (`event-bus.js`, `events.js`, `config.js`, `input-actions.js`)
- `src/renderer/state/*` (`issue-store.js`, `tree-model.js`, `load-controller.js`)
- `src/renderer/components/*` (`toolbar.js`, `tree-view.js`, `splitter.js`, `issue-accordion.js`, `loading-overlay.js`, `settings-dialog.js`, `empty-state.js`)
- `src/renderer/viewport/*` (`viewport.js`, `scene-setup.js`, `render-scheduler.js`, `model-loader.js`, `framing.js`, `dispose.js`)
- `tests/unit/renderer/*` (`issue-store.test.js`, `tree-model.test.js`, `load-controller.test.js`, `framing.test.js`, `dispose.test.js`, `csp-hash.test.js`)

## Key Shared Contracts
- Preload global: `window.viewerApi` (see `src/shared/contracts.js` and `src/shared/ipc-channels.json`).
- Renderer never receives raw filesystem paths for models—only `relPath` (POSIX `/` relative to current root) and `asset://<token>/...` URLs.
- All `asset://` URLs are session-scoped and revoked on model switch / `releaseAsset(assetId)` / root change.
- For converted `.blend` models (`format === 'blend'`), the viewport loads **all** entries in `gltf.scenes` into a single root group; for native `.glb`/`.gltf`, it loads `gltf.scene || gltf.scenes[0]`.
- `model:load` accepts `{ relPath, requestId }` and returns `{ requestId, status: 'ready', assetId, url, format, fromCache, issues } | { requestId, status: 'failed', issues } | { requestId, status: 'cancelled' }`.
- Every `Issue` follows `{ code, severity, source, message, detail?, resource?, count?, action? }`.
