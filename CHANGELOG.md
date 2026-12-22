# Changelog

## 0.2.0 — 2026-12-22
- Implemented complete v1 Windows desktop app:
  - **Backend (Claude Opus):** Electron shell, security hardening, `app://` and session-scoped `asset://` protocols with `.gltf` relative allowlist and UNC blocking, sandboxed preload bridge, recursive pruned folder scanner, Blender 5.3 locator & headless conversion pipeline with RNA validation, structured JSON reports, `%LOCALAPPDATA%` disk cache with external dependency invalidation and LRU eviction, dev reload script, unit/Python/real-Blender integration tests, and Codex review fixes.
  - **Frontend (Codex Astra):** Resizable two-pane layout, accessible WAI-ARIA folder tree, toolbar & Blender settings dialog, always-visible top-right error accordion (`"No issues"` when clean), loading overlay, stale-load cancellation, Three.js viewport with procedural `RoomEnvironment` + neutral lighting, multi-scene `.blend` support, auto-framing, deep resource disposal, strict import-map CSP hash, and renderer unit tests.
  - **Config & Docs (Coordinator):** Removed `export_loglevel` from `exporter-options.json` (Blender 5.3.43 exporter bug), updated `ARCHITECTURE.md`, added `TECH_DEBT.md`.

## 0.1.0 — 2026-12-22
- Initial v1 implementation planned collaboratively with Claude Opus and Codex Astra.
- Defined shared contracts, configuration JSON files, Blender 5.3 exporter options, and security architecture.
