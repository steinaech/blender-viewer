# Manual Testing Checklist — Blender Viewer v1

- [ ] App launches as a standalone Windows window (no browser tab or extra console window).
- [ ] Empty state renders cleanly before any folder is opened.
- [ ] **Open Folder** launches the native directory picker; cancelling preserves the existing root.
- [ ] Folder tree displays only `.blend`, `.glb`, and `.gltf` files; empty subfolders (recursively) are hidden.
- [ ] Closing and relaunching restores the last opened root directory and splitter width.
- [ ] Resizing the splitter works with mouse drag and keyboard arrows without distorting the 3D viewport.
- [ ] Native `.glb` and `.gltf` (with relative `.bin` and texture folders) render with textures and without Blender.
- [ ] Multi-object `.blend` files convert via headless Blender and render all objects with packed and external relative textures.
- [ ] Top-right error accordion is always visible and shows **`No issues`** on a clean scene (`aria-disabled`).
- [ ] Opening a scene with a missing texture updates the accordion to **`1 issue`** (or **`N issues`**) and expands to list details; switching models resets it cleanly.
- [ ] Rapidly clicking 5 different models renders only the final selection, disposes previous resources, and leaves no orphaned `blender.exe` processes.
- [ ] Orbit, pan, zoom, Frame (`F`), and Reset View (`Home`) work on both tiny and huge models.
- [ ] Reopening an unchanged `.blend` is an instant cache hit (no Blender launch) and preserves previous conversion warnings.
- [ ] Editing a `.blend` or one of its external textures invalidates the cache and triggers reconversion.
- [ ] Missing/invalid Blender executable surfaces an issue with an **Open Blender Settings** action; manual selection persists and **Use auto-detect** clears it.
- [ ] Repeatedly switching between models keeps `renderer.info.memory` stable.
- [ ] Keyboard navigation and focus rings work across toolbar, tree, splitter, settings dialog, and error accordion.
