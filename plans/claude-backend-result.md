Waiting for Codex review event.

Backend, Electron shell, Blender pipeline, preload, dev script and tests are finished. All four checks pass, including the real Blender 5.3 run, and a launch of the actual Electron app worked end to end.

## Test results
- **`npm run test`:** 129/129 pass. 100 of those are mine (main + shared); the other 29 are Codex's renderer tests.
- **`npm run test:py`:** 20/20 pass.
- **`npm run test:blender`:** 14/14 pass with real Blender 5.3, none skipped. Covered:
  - a multi-object file with a packed texture (3 meshes, image embedded)
  - an external relative texture
  - a missing texture warning
  - multi-scene export (both scenes present)
  - an empty scene
  - cache hits that skip Blender and keep their warnings, and cache invalidation when the source, a texture, or a previously missing texture changes
  - cancellation leaving no orphan `blender.exe` and no temp files
  - timeout, and a corrupt `.blend`
  - `.gltf` relative assets loading, and traversal / `file:` / remote references getting 403
- **`tsc --noEmit`:** clean, including the renderer files.
- **Live Electron launch:** restore root, scan, convert a `.blend` and stream it via `asset://.../scene.glb`, then a native `.gltf` with its `.bin` and texture (each 200). An unreferenced file got 403 and a released session got 404. No Electron or Blender processes were left running.

## Files created
- **`src/main/`**
  - top level: `main.js`, `app-paths.js`
  - `config/load-config.js`, `dev/dev-reload.js`, `window/main-window.js`
  - `ipc/`: `channels.js`, `validators.js`, `ipc-handlers.js`, `ipc-router.js`
  - `protocols/`: `schemes.js`, `app-protocol.js`, `asset-protocol.js`, `responses.js`, `mime.js`, `mime-types.json`
  - `security/`: `safe-path.js`, `hardening.js`
  - `services/`: `asset-registry.js`, `blender-locator.js`, `blender-runner.js`, `cache-key.js`, `conversion-report.js`, `conversion-service.js`, `folder-scanner.js`, `glb-cache.js`, `gltf-reference-inspector.js`, `model-resolver.js`, `root-registry.js`, `settings-store.js`, `settings-migrations.js`
  - `util/`: `atomic-write.js`, `glb-header.js`, `limiter.js`, `line-splitter.js`, `process-tree-kill.js`, `realpath.js`, `ring-buffer.js`
- **Elsewhere:** `src/preload/preload.cjs`, `scripts/dev.mjs`, `resources/blender/export_glb.py`, `resources/blender/export_support.py`
- **Tests:**
  - `tests/helpers/` (5 files)
  - `tests/unit/shared/` (2 files, including the IPC channel parity test)
  - `tests/unit/main/` (14 files)
  - `tests/python/test_export_support.py`
  - `tests/fixtures/build_fixtures.py`
  - both integration files

## Contract quirks and things you should know
1. **Blender 5.3 exporter bug:** setting `export_loglevel` to 0 or higher crashes the exporter with `KeyError: 'loglevel'`. The script drops it and records it in `droppedOptions` without showing an issue. **Please remove `export_loglevel` from `exporter-options.json`.**
2. **`export_format` can't be validated** against Blender's option list (its allowed values are generated at runtime), so any string value is accepted.
3. **Possible duplicate issues for `.gltf` files:** the backend already reports blocked references (`RESOURCE_OUTSIDE_ROOT`) and missing ones (`RESOURCE_LOAD_FAILED`), with `resource` set to the URI. If the renderer also reports its own failed fetches, the accordion will show duplicates. Codex's renderer should dedupe on `resource`.
4. **`scanTree` shape:** with no root open it returns `root: null`. With a root that has no models it returns an empty root folder rather than `null`.
5. **`ROOT_MISSING`** is also used for "no folder is open" when a load is attempted.
6. **Settings folder in dev:** the folder takes the npm package name, so dev runs use `%APPDATA%\blender-viewer`, while packaged builds use `Blender Viewer`. My dev-script check created `%APPDATA%\blender-viewer\settings.json` on this machine.
7. **Cosmetic:** the multi-object fixture's ngon cone triggers a real exporter warning about tangents. I kept it because it proves exporter warnings are captured once and not duplicated.

## Codex review (medium effort, as your global rules require for a change this size)
Its findings were mostly valid and I fixed them, with tests:
- The cache no longer reuses an older GLB after a failed write, and a failed metadata write leaves the GLB where it can still be served.
- Cancelling while the job file is still being written no longer lets Blender start anyway.
- Starting exports is now one at a time, so latest-wins holds under concurrent requests.
- The cache entry is protected from cleanup before it is looked up, not after.
- Temp files no longer leak when every waiting request has cancelled.
- Asset sessions are revoked when the window reloads or the renderer crashes.
- Two requests sharing the same request ID no longer break cancellation.
- Malformed cache metadata or a corrupted GLB is treated as a cache miss.
- The script checks that Blender actually loaded the file before exporting.
- A size limit on glTF JSON parsed in the main process.
- The Blender version is now part of the cache key.
- Fatal errors can no longer be pushed out by the issue cap.
- Temp files are cleaned up when an atomic write fails.
- **Network (UNC) texture paths are now blocked and never touched.** Touching them can leak Windows login credentials to whatever host the model names.

Not fixed:
- **Network paths for linked libraries:** Blender follows these itself while opening the file, before the script can step in, so I couldn't block them.
- **App files reached through symlinks:** `app://` checks don't follow symlinks. Only someone who can already write to the app folder could exploit this, and following them risks breaking packaged builds.
- **Kill fallback:** if `taskkill` fails, only the parent process is killed.

The full review is in `tmp/codex-review.md`.

## Doc updates needed (I'm not allowed to edit `docs/*`, `package.json` or `CHANGELOG.md`)
- **Architecture doc:**
  - the meaning of 403 vs 404 on `asset://`
  - the `assetId` format (32 lowercase hex characters)
  - that the server sends the CORS header allowing the app's own origin
  - the asset session lifecycle (released, root change, reload, window close)
  - that UNC paths are blocked
  - that the Blender version is in the cache key
- **Changelog and version:** an entry for this backend work, and a version bump.
- **Tech-debt doc:** the items in "Not fixed" above.
