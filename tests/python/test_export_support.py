"""Unit tests for resources/blender/export_support.py (no bpy required)."""

import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "resources", "blender"))

import export_support as support  # noqa: E402


def make_glb(json_bytes=b'{"asset":{"version":"2.0"}}', declared_length=None, magic=support.GLB_MAGIC, version=2):
    padded = json_bytes + b" " * ((4 - len(json_bytes) % 4) % 4)
    total = 12 + 8 + len(padded)
    header = struct.pack("<III", magic, version, declared_length if declared_length is not None else total)
    chunk = struct.pack("<II", len(padded), support.GLB_CHUNK_JSON)
    return header + chunk + padded


def rna_prop(identifier, prop_type, items=None, flag=False):
    return SimpleNamespace(
        identifier=identifier,
        type=prop_type,
        is_enum_flag=flag,
        enum_items=[SimpleNamespace(identifier=item) for item in (items or [])],
    )


class ParseLogLineTests(unittest.TestCase):
    def test_exporter_console_format(self):
        self.assertEqual(
            support.parse_log_line("10:39:38 | WARNING: Cone: Could not calculate tangents."),
            ("WARNING", "Cone: Could not calculate tangents."),
        )

    def test_plain_and_print_formats(self):
        self.assertEqual(support.parse_log_line("ERROR: boom"), ("ERROR", "boom"))
        self.assertEqual(support.parse_log_line("ERROR Profiling already started"), ("ERROR", "Profiling already started"))
        self.assertEqual(support.parse_log_line("Warning: blender op"), ("WARNING", "blender op"))
        self.assertEqual(support.parse_log_line("CRITICAL | dead"), ("CRITICAL", "dead"))
        self.assertEqual(support.parse_log_line("10:00:00 | INFO: Starting glTF 2.0 export"), ("INFO", "Starting glTF 2.0 export"))

    def test_unrecognised(self):
        self.assertIsNone(support.parse_log_line("Blender quit"))
        self.assertIsNone(support.parse_log_line("WARNING:"))
        self.assertIsNone(support.parse_log_line("Warnings are fine"))
        self.assertIsNone(support.parse_log_line(None))

    def test_level_to_code(self):
        self.assertEqual(support.level_to_issue_code("WARNING"), "EXPORT_WARNING")
        self.assertEqual(support.level_to_issue_code("CRITICAL"), "EXPORT_ERROR")
        self.assertEqual(support.level_to_issue_code("ERROR"), "EXPORT_ERROR")
        self.assertIsNone(support.level_to_issue_code("INFO"))


class IssueCollectorTests(unittest.TestCase):
    def test_dedupes_with_count_and_caps(self):
        collector = support.IssueCollector(max_issues=2)
        collector.add("MISSING_TEXTURE", "gone", resource="a.png", detail="M1")
        collector.add("MISSING_TEXTURE", "gone", resource="a.png", detail="M2")
        collector.add("MISSING_TEXTURE", "gone", resource="b.png")
        collector.add("EXPORT_WARNING", "over cap")
        issues = collector.to_list()
        self.assertEqual(len(issues), 2)
        self.assertEqual(issues[0]["count"], 2)
        self.assertEqual(issues[0]["detail"], "M1")
        self.assertNotIn("count", issues[1])
        self.assertTrue(collector.has_code("MISSING_TEXTURE"))
        self.assertFalse(collector.has_code("EXPORT_WARNING"))

    def test_fatal_codes_survive_the_cap(self):
        collector = support.IssueCollector(max_issues=2)
        collector.add("MISSING_TEXTURE", "a")
        collector.add("EXPORT_WARNING", "b")
        collector.add("EXPORT_FAILED", "boom")
        codes = [issue["code"] for issue in collector.to_list()]
        self.assertEqual(codes, ["MISSING_TEXTURE", "EXPORT_FAILED"])
        collector.add("INVALID_GLB", "bad")
        collector.add("BLEND_OPEN_FAILED", "dropped: no non-fatal left")
        self.assertEqual([issue["code"] for issue in collector.to_list()], ["EXPORT_FAILED", "INVALID_GLB"])

    def test_make_issue_omits_empty_fields(self):
        self.assertEqual(support.make_issue("X", "msg"), {"code": "X", "message": "msg"})
        self.assertEqual(
            support.make_issue("X", "msg", severity="error", detail="d", resource="r"),
            {"code": "X", "message": "msg", "severity": "error", "detail": "d", "resource": "r"},
        )


class OptionFilterTests(unittest.TestCase):
    def setUp(self):
        self.props = support.describe_rna_properties(
            [
                rna_prop("rna_type", "POINTER"),
                rna_prop("export_format", "ENUM", items=[]),  # dynamic enum: no static items
                rna_prop("export_materials", "ENUM", items=["EXPORT", "NONE"]),
                rna_prop("export_flags", "ENUM", items=["A", "B"], flag=True),
                rna_prop("use_active_scene", "BOOLEAN"),
                rna_prop("export_loglevel", "INT"),
                rna_prop("export_scale", "FLOAT"),
                rna_prop("export_texture_dir", "STRING"),
            ]
        )

    def test_describe_skips_rna_type_and_marks_dynamic_enums(self):
        self.assertNotIn("rna_type", self.props)
        self.assertIsNone(self.props["export_format"]["enum_items"])
        self.assertEqual(self.props["export_materials"]["enum_items"], {"EXPORT", "NONE"})

    def test_filters_unknown_wrong_type_and_bad_enum(self):
        accepted, dropped = support.filter_exporter_options(
            {
                "export_format": "GLB",
                "export_materials": "BOGUS",
                "export_flags": ["A"],
                "use_active_scene": False,
                "export_scale": 2,
                "export_texture_dir": 5,
                "export_not_real": True,
                "export_loglevel": 30,
                "filepath": "C:/evil.glb",
            },
            self.props,
        )
        self.assertEqual(
            accepted,
            {"export_format": "GLB", "export_flags": {"A"}, "use_active_scene": False, "export_scale": 2},
        )
        reasons = {item["name"]: item for item in dropped}
        self.assertEqual(set(reasons), {"export_materials", "export_texture_dir", "export_not_real", "export_loglevel", "filepath"})
        self.assertTrue(reasons["export_loglevel"]["known"])
        self.assertFalse(reasons["export_not_real"]["known"])
        self.assertIn("enum", reasons["export_materials"]["reason"])

    def test_bool_is_not_an_int(self):
        accepted, dropped = support.filter_exporter_options({"export_loglevel": True}, self.props, known_broken={})
        self.assertEqual(accepted, {})
        self.assertEqual(dropped[0]["name"], "export_loglevel")

    def test_real_exporter_options_file_is_accepted_shape(self):
        path = os.path.join(os.path.dirname(__file__), "..", "..", "resources", "blender", "exporter-options.json")
        with open(path, "r", encoding="utf-8") as handle:
            options = json.load(handle)["options"]
        self.assertFalse(options["use_active_scene"], "all scenes must export")
        self.assertEqual(options["export_format"], "GLB")


class GlbHeaderTests(unittest.TestCase):
    def write(self, data):
        handle = tempfile.NamedTemporaryFile(delete=False, suffix=".glb")
        handle.write(data)
        handle.close()
        self.addCleanup(os.unlink, handle.name)
        return handle.name

    def test_valid(self):
        ok, error, info = support.validate_glb_header(self.write(make_glb()))
        self.assertTrue(ok, error)
        self.assertEqual(info["version"], 2)

    def test_invalid_cases(self):
        self.assertFalse(support.validate_glb_header(self.write(b"tiny"))[0])
        self.assertFalse(support.validate_glb_header(self.write(make_glb(magic=0x12345678)))[0])
        self.assertFalse(support.validate_glb_header(self.write(make_glb(version=1)))[0])
        self.assertFalse(support.validate_glb_header(self.write(make_glb(declared_length=999)))[0])
        ok, error, _ = support.validate_glb_header(os.path.join(tempfile.gettempdir(), "definitely-missing-bv.glb"))
        self.assertFalse(ok)
        self.assertIn("missing", error)


class AtomicWriteTests(unittest.TestCase):
    def test_writes_json_and_leaves_no_temp(self):
        directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, directory, True)
        target = os.path.join(directory, "report.json")
        support.write_json_atomic(target, {"a": 1, "s": {"x"}})
        support.write_json_atomic(target, {"a": 2, "s": {"y"}})
        with open(target, "r", encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), {"a": 2, "s": ["y"]})
        self.assertEqual(os.listdir(directory), ["report.json"])


class JobAndReportTests(unittest.TestCase):
    def test_parse_job_args(self):
        self.assertEqual(support.parse_job_args(["blender", "--python", "x.py", "--", "--job", "j.json"]), "j.json")
        for bad in (["blender"], ["--", "--job"], ["--", "--other", "x"], ["--", "--job", "a", "b"]):
            with self.assertRaises(ValueError):
                support.parse_job_args(bad)

    def test_load_job_validation(self):
        directory = tempfile.mkdtemp()
        path = os.path.join(directory, "job.json")
        self.addCleanup(shutil.rmtree, directory, True)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"input": "a.blend", "outputGlb": "o.glb", "reportJson": "r.json", "exporterOptions": {}}, handle)
        self.assertEqual(support.load_job(path)["input"], "a.blend")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"input": "a.blend", "outputGlb": "", "reportJson": "r.json", "exporterOptions": {}}, handle)
        with self.assertRaises(ValueError):
            support.load_job(path)
        with open(path, "w", encoding="utf-8") as handle:
            json.dump([1, 2], handle)
        with self.assertRaises(ValueError):
            support.load_job(path)

    def test_new_report_shape(self):
        report = support.new_report("5.3.0")
        self.assertEqual(
            set(report),
            {"reportVersion", "scriptVersion", "blenderVersion", "status", "issues", "dependencies", "droppedOptions", "stats"},
        )
        self.assertEqual(report["status"], "failed")

    def test_dependencies(self):
        handle = tempfile.NamedTemporaryFile(delete=False)
        handle.write(b"abc")
        handle.close()
        self.addCleanup(os.unlink, handle.name)
        deps = support.DependencyList()
        deps.add(handle.name)
        deps.add(handle.name.upper() if os.name == "nt" else handle.name)
        deps.add(os.path.join(tempfile.gettempdir(), "missing-bv-dep.png"))
        items = deps.to_list()
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["size"], 3)
        self.assertTrue(items[0]["exists"])
        self.assertEqual(items[1], {"path": items[1]["path"], "exists": False, "mtimeMs": None, "size": None})

    def test_network_paths_are_never_touched(self):
        self.assertTrue(support.is_network_path(r"\\evil-host\share\tex.png"))
        self.assertTrue(support.is_network_path("//evil-host/share/tex.png"))
        self.assertTrue(support.is_network_path("\\\\?\\C:\\x.png"))
        self.assertFalse(support.is_network_path(r"C:\models\tex.png"))
        self.assertFalse(support.is_network_path(r"\rooted\tex.png"))
        self.assertFalse(support.is_network_path(None))
        dependency = support.make_dependency(r"\\evil-host\share\tex.png")
        self.assertEqual(dependency, {"path": r"\\evil-host\share\tex.png", "exists": False, "network": True, "mtimeMs": None, "size": None})

    def test_versions_and_udim(self):
        self.assertEqual(support.format_version((5, 3, 0)), "5.3.0")
        self.assertTrue(support.is_newer_version((5, 4, 0), (5, 3, 0)))
        self.assertFalse(support.is_newer_version((5, 3, 9), (5, 3, 0)))
        self.assertEqual(support.expand_udim_paths("t.<UDIM>.png", [1001, 1002]), ["t.1001.png", "t.1002.png"])
        self.assertEqual(support.expand_udim_paths("t.png", [1001]), ["t.png"])


if __name__ == "__main__":
    unittest.main()
