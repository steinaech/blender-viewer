"""Headless Blender entry script: converts a .blend file to a self-contained .glb.

Invoked by src/main/services/blender-runner.js as:

    blender.exe --background --factory-startup --disable-autoexec \
        --python-exit-code 9 --python export_glb.py -- --job <job.json>

The job JSON carries ``input``, ``outputGlb``, ``reportJson``,
``exporterOptions`` and optionally ``progressPrefix`` / ``maxIssues``.
A structured JSON report is always written (atomically) in ``finally``.
"""

import logging
import os
import sys
import traceback
import warnings

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy  # noqa: E402  (Blender module, only available inside Blender)

import export_support as support  # noqa: E402

DEFAULT_PROGRESS_PREFIX = "@@BV_PROGRESS "
DEFAULT_MAX_ISSUES = 200
MAX_DETAIL_CHARS = 4000

GEOMETRY_OBJECT_TYPES = {"MESH", "CURVE", "SURFACE", "FONT", "META"}
SKIPPED_OBJECT_TYPES = {
    "VOLUME": "Volume",
    "GREASEPENCIL": "Grease Pencil",
    "GPENCIL": "Grease Pencil",
    "POINTCLOUD": "Point Cloud",
    "CURVES": "Hair Curves",
}
SUPPORTED_SURFACE_NODES = {
    "BSDF_PRINCIPLED",
    "EMISSION",
    "MIX_SHADER",
    "ADD_SHADER",
    "BSDF_DIFFUSE",
    "BSDF_TRANSPARENT",
    "GROUP",
    "REROUTE",
}
NON_PROCEDURAL_TEXTURE_NODES = {"TEX_IMAGE", "TEX_ENVIRONMENT"}
IGNORED_IMAGE_TYPES = {"RENDER_RESULT", "COMPOSITING"}


class ExitRequest(Exception):
    """Raised to stop the pipeline with a specific exit code."""

    def __init__(self, exit_code):
        super().__init__(exit_code)
        self.exit_code = exit_code


class LogCapture(logging.Handler):
    """Captures WARNING+ records from the root and glTF exporter loggers once each."""

    def __init__(self):
        super().__init__(level=logging.WARNING)
        self.entries = []

    def emit(self, record):
        if getattr(record, "_bv_seen", False):
            return
        record._bv_seen = True
        try:
            message = record.getMessage()
        except Exception:  # noqa: BLE001 - malformed log args must never break export
            message = str(record.msg)
        self.entries.append((record.levelname.upper(), message.strip()))


class StreamTee:
    """Mirrors writes to the original stream while recording complete lines."""

    def __init__(self, original):
        self._original = original
        self._pending = ""
        self.lines = []

    def write(self, text):
        self._original.write(text)
        self._pending += text
        while "\n" in self._pending:
            line, self._pending = self._pending.split("\n", 1)
            self.lines.append(line)
        return len(text)

    def flush(self):
        self._original.flush()

    def finish(self):
        if self._pending:
            self.lines.append(self._pending)
            self._pending = ""

    def __getattr__(self, name):
        return getattr(self._original, name)


class Exporter:
    def __init__(self):
        self.job = None
        self.progress_prefix = DEFAULT_PROGRESS_PREFIX
        self.issues = support.IssueCollector(DEFAULT_MAX_ISSUES)
        self.dependencies = support.DependencyList()
        self.report = support.new_report(support.format_version(bpy.app.version))
        self.stats = {}

    # ----------------------------------------------------------------- helpers
    def progress(self, stage):
        stream = sys.__stdout__
        stream.write("%s%s\n" % (self.progress_prefix, stage))
        stream.flush()

    # -------------------------------------------------------------------- steps
    def load_job(self):
        try:
            job_path = support.parse_job_args(sys.argv)
            self.job = support.load_job(job_path)
        except (ValueError, OSError) as exc:
            self.issues.add("BAD_ARGS", "Invalid conversion job", detail=str(exc))
            raise ExitRequest(support.EXIT_BAD_ARGS)
        self.progress_prefix = self.job.get("progressPrefix") or DEFAULT_PROGRESS_PREFIX
        max_issues = self.job.get("maxIssues")
        if isinstance(max_issues, int) and max_issues > 0:
            self.issues = support.IssueCollector(max_issues)

    def open_blend(self):
        self.progress("opening")
        source = self.job["input"]
        if not os.path.isfile(source):
            self.issues.add("BLEND_OPEN_FAILED", "The .blend file does not exist", resource=os.path.basename(source))
            raise ExitRequest(support.EXIT_OPEN_FAILED)
        try:
            result = bpy.ops.wm.open_mainfile(filepath=source, load_ui=False)
        except Exception as exc:  # noqa: BLE001 - Blender raises RuntimeError with varied messages
            self.issues.add(
                "BLEND_OPEN_FAILED",
                "Blender could not open the .blend file",
                detail=str(exc)[:MAX_DETAIL_CHARS],
                resource=os.path.basename(source),
            )
            raise ExitRequest(support.EXIT_OPEN_FAILED)
        loaded = bpy.data.filepath
        if "FINISHED" not in result or not loaded or os.path.normcase(os.path.abspath(loaded)) != os.path.normcase(os.path.abspath(source)):
            # Never fall through to auditing/exporting the factory startup scene.
            self.issues.add(
                "BLEND_OPEN_FAILED",
                "Blender did not load the .blend file",
                detail="open_mainfile returned %s" % sorted(result),
                resource=os.path.basename(source),
            )
            raise ExitRequest(support.EXIT_OPEN_FAILED)
        if getattr(bpy.app, "autoexec_fail", False):
            self.issues.add(
                "AUTOEXEC_BLOCKED",
                "Embedded Python scripts were not run; driven or scripted geometry may differ",
                detail=getattr(bpy.app, "autoexec_fail_message", "") or None,
            )
        file_version = tuple(getattr(bpy.data, "version", (0, 0, 0)))
        if support.is_newer_version(file_version, tuple(bpy.app.version)):
            self.issues.add(
                "BLEND_NEWER_THAN_BLENDER",
                "File was saved by Blender %s, newer than Blender %s"
                % (support.format_version(file_version), support.format_version(bpy.app.version)),
            )

    def audit(self):
        self.progress("auditing")
        self.audit_libraries()
        objects = self.collect_scene_objects()
        materials = self.collect_materials(objects)
        image_users = {}
        for material in materials:
            self.audit_material(material, image_users)
        self.audit_images(image_users)
        self.audit_objects(objects)
        self.stats.update(
            {
                "sceneCount": len(bpy.data.scenes),
                "objectCount": len(objects),
                "materialCount": len(materials),
                "imageCount": len(image_users),
            }
        )

    def audit_libraries(self):
        for library in bpy.data.libraries:
            raw = library.filepath
            resolved = bpy.path.abspath(raw)
            dependency = self.dependencies.add(resolved)
            if support.is_network_path(resolved):
                self.issues.add("MISSING_LIBRARY", "Linked library on a network path is not supported", resource=raw)
            elif dependency is None or not dependency["exists"]:
                self.issues.add("MISSING_LIBRARY", "Linked library file not found", resource=raw)

    @staticmethod
    def collect_scene_objects():
        seen = {}
        for scene in bpy.data.scenes:
            for obj in scene.objects:
                seen.setdefault(obj.name_full, obj)
        return list(seen.values())

    @staticmethod
    def collect_materials(objects):
        materials = {}
        for obj in objects:
            for slot in getattr(obj, "material_slots", []):
                material = slot.material
                if material is not None:
                    materials.setdefault(material.name_full, material)
        return list(materials.values())

    def audit_material(self, material, image_users):
        with warnings.catch_warnings():
            # Material.use_nodes is deprecated (always True) in Blender 5.x but
            # still meaningful on 4.x; read it without emitting a warning.
            warnings.simplefilter("ignore", DeprecationWarning)
            uses_nodes = getattr(material, "use_nodes", True)
        tree = material.node_tree if uses_nodes else None
        if tree is None:
            return
        self.check_surface_output(material, tree)
        visited = set()
        self.walk_tree(material, tree, image_users, visited)

    def check_surface_output(self, material, tree):
        outputs = [node for node in tree.nodes if node.type == "OUTPUT_MATERIAL"]
        active = [node for node in outputs if getattr(node, "is_active_output", False)] or outputs
        if not active:
            return
        surface = active[0].inputs.get("Surface")
        if surface is None or not surface.is_linked:
            return
        source_node = surface.links[0].from_node
        if source_node.type not in SUPPORTED_SURFACE_NODES:
            self.issues.add(
                "MATERIAL_APPROXIMATED",
                "Shader '%s' is not supported by glTF and will be approximated" % source_node.bl_label,
                resource=material.name,
            )
        volume = active[0].inputs.get("Volume")
        if volume is not None and volume.is_linked:
            self.issues.add("MATERIAL_APPROXIMATED", "Volume shaders are not exported", resource=material.name)

    def walk_tree(self, material, tree, image_users, visited):
        if tree is None or tree.name_full in visited:
            return
        visited.add(tree.name_full)
        for node in tree.nodes:
            linked = any(output.is_linked for output in node.outputs)
            if node.type == "TEX_IMAGE":
                if node.image is None:
                    if linked:
                        self.issues.add("MATERIAL_APPROXIMATED", "Image Texture node has no image", resource=material.name)
                    continue
                image_users.setdefault(node.image.name_full, (node.image, set()))[1].add(material.name)
            elif node.type.startswith("TEX_") and node.type not in NON_PROCEDURAL_TEXTURE_NODES and linked:
                self.issues.add(
                    "MATERIAL_APPROXIMATED",
                    "Procedural texture '%s' is not exported" % node.bl_label,
                    resource=material.name,
                )
            elif node.type == "GROUP" and getattr(node, "node_tree", None) is not None:
                self.walk_tree(material, node.node_tree, image_users, visited)

    def audit_images(self, image_users):
        packed = external = missing = 0
        for image, material_names in image_users.values():
            if image.type in IGNORED_IMAGE_TYPES:
                continue
            detail = "Used by material(s): %s" % ", ".join(sorted(material_names))
            raw = image.filepath_raw or image.filepath
            is_packed = bool(image.packed_file) or len(getattr(image, "packed_files", [])) > 0
            if image.source == "TILED":
                self.issues.add("UDIM_UNSUPPORTED", "UDIM texture: only the first tile is exported", detail=detail, resource=raw or image.name)
                if not is_packed and raw:
                    base = bpy.path.abspath(raw, library=image.library)
                    for tile_path in support.expand_udim_paths(base, [tile.number for tile in image.tiles]):
                        self.dependencies.add(tile_path)
                continue
            if image.source in ("SEQUENCE", "MOVIE"):
                self.issues.add(
                    "UNSUPPORTED_IMAGE_SOURCE",
                    "Image %s exported as a single still frame" % image.source.lower(),
                    detail=detail,
                    resource=raw or image.name,
                )
                if not is_packed and raw:
                    self.dependencies.add(bpy.path.abspath(raw, library=image.library))
                continue
            if image.source != "FILE":
                continue
            if is_packed:
                packed += 1
                continue
            if not raw:
                missing += 1
                self.issues.add("MISSING_TEXTURE", "Texture '%s' has no file path" % image.name, detail=detail, resource=image.name)
                continue
            resolved = bpy.path.abspath(raw, library=image.library)
            if support.is_network_path(resolved):
                # Clearing the path stops the exporter from reaching out to a model-chosen host.
                missing += 1
                self.dependencies.add(resolved)
                image.filepath = ""
                self.issues.add("MISSING_TEXTURE", "Network texture paths are blocked", detail=detail, resource=raw)
                continue
            dependency = self.dependencies.add(resolved)
            if dependency["exists"]:
                external += 1
            else:
                missing += 1
                self.issues.add("MISSING_TEXTURE", "Texture file not found", detail=detail, resource=raw)
        self.stats.update({"packedImageCount": packed, "externalImageCount": external, "missingImageCount": missing})

    def audit_objects(self, objects):
        skipped = {}
        geometry_count = 0
        for obj in objects:
            if obj.type in SKIPPED_OBJECT_TYPES:
                skipped.setdefault(SKIPPED_OBJECT_TYPES[obj.type], []).append(obj.name)
                continue
            if obj.type not in GEOMETRY_OBJECT_TYPES:
                continue
            if obj.type == "MESH" and len(obj.data.vertices) == 0 and len(obj.modifiers) == 0:
                continue
            geometry_count += 1
        for label, names in sorted(skipped.items()):
            self.issues.add(
                "OBJECTS_SKIPPED",
                "%d %s object(s) cannot be exported to glTF" % (len(names), label),
                detail=", ".join(sorted(names)),
            )
        if geometry_count == 0:
            self.issues.add("NO_GEOMETRY", "The .blend file contains no exportable geometry")
        self.stats["geometryObjectCount"] = geometry_count

    def ensure_exporter(self):
        if hasattr(bpy.ops.export_scene, "gltf"):
            try:
                bpy.ops.export_scene.gltf.get_rna_type()
                return
            except (AttributeError, KeyError, RuntimeError):
                pass
        import addon_utils

        addon_utils.enable("io_scene_gltf2", default_set=True)

    def export(self):
        self.progress("exporting")
        self.ensure_exporter()
        properties = support.describe_rna_properties(bpy.ops.export_scene.gltf.get_rna_type().properties)
        accepted, dropped = support.filter_exporter_options(self.job["exporterOptions"], properties)
        self.report["droppedOptions"] = [
            {"name": item["name"], "reason": item["reason"], "known": item["known"]} for item in dropped
        ]
        for item in dropped:
            if not item["known"]:
                self.issues.add(
                    "EXPORTER_OPTION_UNSUPPORTED",
                    "Exporter option '%s' is unavailable (%s)" % (item["name"], item["reason"]),
                )

        capture = LogCapture()
        loggers = [logging.getLogger(), logging.getLogger("glTFImporter"), logging.getLogger("glTFImporter_errors")]
        for logger in loggers:
            logger.addHandler(capture)
        stdout_tee = StreamTee(sys.stdout)
        stderr_tee = StreamTee(sys.stderr)
        sys.stdout, sys.stderr = stdout_tee, stderr_tee
        output = self.job["outputGlb"]
        try:
            result = bpy.ops.export_scene.gltf(filepath=output, **accepted)
        except Exception:  # noqa: BLE001 - exporter failures surface as RuntimeError
            self.issues.add("EXPORT_FAILED", "glTF exporter raised an error", detail=traceback.format_exc()[-MAX_DETAIL_CHARS:])
            raise ExitRequest(support.EXIT_EXPORT_FAILED)
        finally:
            sys.stdout, sys.stderr = stdout_tee._original, stderr_tee._original
            stdout_tee.finish()
            stderr_tee.finish()
            for logger in loggers:
                logger.removeHandler(capture)
            self.merge_logs(capture, stdout_tee.lines + stderr_tee.lines)
        if "FINISHED" not in result:
            self.issues.add("EXPORT_FAILED", "glTF exporter did not finish", detail=str(sorted(result)))
            raise ExitRequest(support.EXIT_EXPORT_FAILED)

    def merge_logs(self, capture, tee_lines):
        captured = set()
        for level, message in capture.entries:
            code = support.level_to_issue_code(level)
            if code and message:
                captured.add(message)
                self.issues.add(code, message)
        for line in tee_lines:
            parsed = support.parse_log_line(line)
            if parsed is None:
                continue
            level, message = parsed
            code = support.level_to_issue_code(level)
            if code and message not in captured:
                captured.add(message)
                self.issues.add(code, message)

    def finalize(self):
        self.progress("finalizing")
        ok, error, info = support.validate_glb_header(self.job["outputGlb"])
        if not ok:
            self.issues.add("INVALID_GLB", "Exported GLB is invalid", detail=error)
            raise ExitRequest(support.EXIT_EXPORT_FAILED)
        self.stats["glbBytes"] = info["length"]

    # --------------------------------------------------------------------- run
    def run(self):
        exit_code = support.EXIT_OK
        try:
            self.load_job()
            self.open_blend()
            self.audit()
            self.export()
            self.finalize()
            self.report["status"] = "ok"
        except ExitRequest as request:
            exit_code = request.exit_code
        except Exception:  # noqa: BLE001 - any unexpected failure must still produce a report
            self.issues.add("EXPORT_FAILED", "Unexpected conversion script error", detail=traceback.format_exc()[-MAX_DETAIL_CHARS:])
            exit_code = support.EXIT_EXPORT_FAILED
        finally:
            self.report["issues"] = self.issues.to_list()
            self.report["dependencies"] = self.dependencies.to_list()
            self.report["stats"] = self.stats
            if self.job is not None:
                try:
                    support.write_json_atomic(self.job["reportJson"], self.report)
                except OSError as exc:
                    sys.__stderr__.write("ERROR: could not write conversion report: %s\n" % exc)
                    exit_code = exit_code or support.EXIT_EXPORT_FAILED
            sys.__stdout__.flush()
            sys.__stderr__.flush()
        return exit_code


if __name__ == "__main__":
    sys.exit(Exporter().run())
