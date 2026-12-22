# Blender Viewer — v1 Product Spec

## Overview
A lightweight Windows desktop app for opening a root directory, navigating nested subdirectories, and quickly inspecting 3D models with their textures intact—without launching Blender manually.

## Target Platform & Stack
- **Platform:** Windows desktop app (standalone window, no browser tab)
- **Desktop shell:** Electron
- **3D renderer:** Three.js (WebGL)
- **`.blend` conversion:** Headless Blender (`blender.exe --background`) exporting `.blend` → cached `.glb` on demand
  - Auto-detect installed Blender (e.g., `PATH`, `C:\Program Files\Blender Foundation\...\blender.exe`). Verified locally: `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe`.
  - Allow manual override/selection of `blender.exe` if auto-detection fails.
- **Native formats:** `.glb` and `.gltf` loaded directly without conversion (including external `.bin`/texture files referenced by `.gltf`).

## Core Requirements (v1 / Must-Have)

### 1. Open Root Directory & Recursive Folder Tree
- Native OS folder picker to choose a root directory.
- Remember the last opened root directory across app launches.
- Left pane displays a collapsible folder tree showing only supported model files (`.blend`, `.glb`, `.gltf`).
- **Hide empty subfolders:** Recursively hide any directory containing zero supported model files.
- Clicking a model file loads it into the viewport and highlights the active item in the tree.

### 2. Two-Pane Layout
- Resizable split between the left folder tree pane and the right 3D viewport pane.
- Viewport fills the remaining window area.

### 3. Model & Texture Rendering
- **Multi-object `.blend` files:** Open the entire scene as-is (all objects in the file).
- Preserve geometry, UVs, packed textures, and external textures referenced via relative paths.
- `.glb` / `.gltf` load natively with their embedded or referenced textures.

### 4. Top-Right Scene Error Accordion
- Always visible in the top-right corner of the viewport as a collapsible accordion/pill.
- **Clean scene (0 issues):** Shows `"No issues"`.
- **Issues present:** Collapsed header shows count (e.g., `2 issues`); clicking toggles open a list of errors/warnings for the currently open scene (e.g., missing texture files, Blender conversion warnings/stderr, parse/load failures).
- Resets cleanly when switching models or closing a scene.

### 5. Viewport Controls & Neutral Lighting
- Basic camera navigation: orbit/rotate, pan, and zoom.
- Auto-frame the loaded model so it fits comfortably in view regardless of scale.
- Quick reset-view / re-frame action.
- Simple, even neutral lighting (no HDRI rigs, no lighting controls, no shadow-tuning UI).

### 6. Caching & Loading Feedback
- Cache converted `.blend` → `.glb` output on disk, keyed by source path and invalidated when the source file's modified timestamp (or size) changes, so reopening models is fast.
- Show a clear loading state while converting or loading models.
- Cleanly cancel or ignore stale loads if the user clicks another model before the previous load finishes.

## Explicitly Out of Scope (v1 "Won't Do")
- Custom lighting, HDRI environments, shadow tuning, or render-engine switching (Cycles/EEVEE).
- Animation timeline / playback, rigging controls, material editing, or scene outliner / object hiding.
- File management actions (rename, delete, move) from inside the app.
- Bundling Blender inside the installer.
- Cloud sync, sharing links, or multi-user collaboration.
- Formats beyond `.blend`, `.glb`, and `.gltf` in v1 (architecture should keep adding loaders straightforward later).

## Open Technical Design (To Be Proposed by Planning Agents)
- Electron security boundary (`contextIsolation`, `preload`, IPC contract, local file serving/custom protocol for `.gltf` relative assets & cached `.glb`).
- Exact headless Blender Python export script (collecting missing images/external paths, handling Blender 5.3 glTF exporter flags cleanly, surfacing stderr/warnings structured for the error accordion).
- Frontend tooling (vanilla JS/TS vs Vite + React vs minimal TS bundle).
- Disk cache location, eviction/safety, and concurrency/cancellation handling.
- Testing and verification strategy (automated unit tests + smoke verification against real `.blend`/`.glb`/`.gltf` fixtures).
