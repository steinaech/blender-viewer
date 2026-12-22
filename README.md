# Blender Viewer

A lightweight Windows desktop viewer for browsing nested folders of `.blend`, `.glb`, and `.gltf` models with their textures intact.

<img width="1719" height="1009" alt="image" src="https://github.com/user-attachments/assets/866e7667-18ee-4ca4-bcf1-86bcaf75b9d6" />

## Features (v1)
- **Two-pane resizable layout:** recursive folder tree on the left (empty subfolders hidden) and 3D viewport on the right.
- **Native formats:** `.glb` and `.gltf` (including relative `.bin` and texture assets) load directly.
- **`.blend` support:** converts on demand via headless Blender (auto-detected or manually configured) into a cached `.glb` preserving multi-object scenes, packed textures, and relative external textures.
- **Neutral inspection lighting:** procedural neutral `RoomEnvironment` + soft fill lighting with orbit, pan, zoom, auto-framing, and reset view.
- **Always-visible scene error accordion:** top-right viewport accordion displays `"No issues"` when clean, or an expandable list of warnings/errors for the current scene.

## Requirements
- Windows 10/11 (x64)
- Node.js 20+ (tested on v24.21.0)
- Local Blender install (tested with Blender 5.3) for `.blend` files — `.glb`/`.gltf` work without Blender.

## Scripts
- `npm run dev` — Launch Electron with live reload for renderer edits and automatic restart for main/preload changes
- `npm start` — Run the app
- `npm run typecheck` — Type-check JS modules via `tsc --noEmit`
- `npm test` — Run Node unit tests
- `npm run test:py` — Run Python exporter helper unit tests
- `npm run test:blender` — Run real Blender 5.3 integration tests (skips if Blender not found)
- `npm run verify` — Run typecheck, unit tests, and Python tests
- `npm run dist` — Build Windows NSIS installer via `electron-builder`

## Documentation
- [SPEC.md](SPEC.md) — Product requirements
- [plans/final-plan.md](plans/final-plan.md) — Merged implementation plan
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Process boundaries, protocols, caching, and extension points
- [docs/TESTING.md](docs/TESTING.md) — Manual verification checklist
