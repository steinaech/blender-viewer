# Known Issues & Tech Debt

- **UNC linked libraries in `.blend` files:** Blender itself follows linked library paths while opening a `.blend` file before `export_glb.py` runs, so UNC paths on linked libraries cannot be intercepted by the Python exporter (UNC texture paths are already blocked and never touched).
- **Symlinks inside the app bundle:** `app://bundle/` does not follow symlink checks to avoid breaking packaged builds; exploiting this already requires write access to the app installation directory.
- **Process-tree kill fallback:** If `taskkill.exe` fails on Windows, the fallback kills only the parent `blender.exe` process. Evaluate Windows Job Objects if orphaned subprocesses appear in practice.
- **Duplicate `.gltf` resource warnings:** Backend preflight reports blocked (`RESOURCE_OUTSIDE_ROOT`) and missing (`RESOURCE_LOAD_FAILED`) `.gltf` references with `resource` set to the URI; if the renderer also reports the failed fetch, consider deduplicating by `resource` in `issue-store.js`.
- **Preload channel duplication:** `src/preload/preload.cjs` inlines IPC channel names because `sandbox: true` prevents local `require`; guarded by `tests/unit/shared/ipc-contract.test.js`.
- **Deferred from v1:** Draco/Meshopt/KTX2 decoders, procedural shader baking, warm Blender worker process, filesystem watcher (manual Refresh in v1), and Playwright end-to-end UI tests.
