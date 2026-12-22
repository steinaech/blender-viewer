"""Pure-Python helpers for the headless Blender export script.

Nothing in this module imports ``bpy`` so it can be unit tested with a regular
Python interpreter (``python -m unittest``). ``export_glb.py`` imports it from
inside Blender.
"""

import json
import os
import re
import struct
import tempfile

REPORT_VERSION = 1
SCRIPT_VERSION = "1"

# Exit codes shared with the Node runner (src/main/services/conversion-report.js).
EXIT_OK = 0
EXIT_OPEN_FAILED = 3
EXIT_EXPORT_FAILED = 4
EXIT_BAD_ARGS = 5

# Options that exist in the exporter RNA but are known to break it.
# Blender 5.3 (glTF exporter 5.3.43) raises ``KeyError: 'loglevel'`` whenever
# ``export_loglevel >= 0`` because ``export_settings['loglevel']`` is only set
# for the default (-1). Dropping it keeps the exporter's default level, and the
# script's log capture filters below WARNING itself.
KNOWN_BROKEN_OPTIONS = {
    "export_loglevel": "Blender glTF exporter raises KeyError('loglevel') when this is set; default used instead",
}

GLB_MAGIC = 0x46546C67  # b"glTF" little endian
GLB_VERSION = 2
GLB_HEADER_BYTES = 12
GLB_CHUNK_HEADER_BYTES = 8
GLB_CHUNK_JSON = 0x4E4F534A  # b"JSON" little endian

LEVEL_ERROR = "ERROR"
LEVEL_WARNING = "WARNING"
LEVEL_INFO = "INFO"
LEVEL_CRITICAL = "CRITICAL"

_LEVEL_ALIASES = {
    "CRITICAL": LEVEL_CRITICAL,
    "FATAL": LEVEL_CRITICAL,
    "ERROR": LEVEL_ERROR,
    "WARNING": LEVEL_WARNING,
    "WARN": LEVEL_WARNING,
    "INFO": LEVEL_INFO,
}

# "10:36:54 | WARNING: message" (glTF exporter console formatter)
_TIMESTAMP_PREFIX = re.compile(r"^\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s*\|\s*")
# "WARNING: message", "WARNING | message", "WARNING message" (print('WARNING', msg))
_LEVEL_PREFIX = re.compile(r"^(CRITICAL|FATAL|ERROR|WARNING|WARN|INFO)\b\s*[:|]?\s*(.*)$", re.IGNORECASE)


def parse_log_line(line):
    """Parses one exporter log line.

    Returns ``(level, message)`` with an upper-case canonical level, or ``None``
    when the line carries no recognised level prefix.
    """
    if not isinstance(line, str):
        return None
    text = _TIMESTAMP_PREFIX.sub("", line.strip())
    match = _LEVEL_PREFIX.match(text)
    if not match:
        return None
    level = _LEVEL_ALIASES[match.group(1).upper()]
    message = match.group(2).strip()
    if not message:
        return None
    return level, message


def level_to_issue_code(level):
    """Maps a canonical log level to an issue code (or None for info/debug)."""
    if level in (LEVEL_ERROR, LEVEL_CRITICAL):
        return "EXPORT_ERROR"
    if level == LEVEL_WARNING:
        return "EXPORT_WARNING"
    return None


def make_issue(code, message, severity=None, detail=None, resource=None):
    """Builds a report issue dict. Severity is optional (Node maps it via the catalog)."""
    issue = {"code": str(code), "message": str(message)}
    if severity:
        issue["severity"] = severity
    if detail:
        issue["detail"] = str(detail)
    if resource:
        issue["resource"] = str(resource)
    return issue


# Codes that must survive the issue cap (they explain why a conversion failed).
FATAL_CODES = frozenset({"BAD_ARGS", "BLEND_OPEN_FAILED", "EXPORT_FAILED", "EXPORT_ERROR", "INVALID_GLB"})


class IssueCollector:
    """Collects issues, deduping identical ones by incrementing ``count``.

    When full, fatal codes replace the most recent non-fatal issue instead of being dropped.
    """

    def __init__(self, max_issues=200):
        self._max_issues = max_issues
        self._issues = []
        self._index = {}

    @staticmethod
    def _key(issue):
        return (issue.get("code"), issue.get("message"), issue.get("resource"))

    def add(self, code, message, severity=None, detail=None, resource=None):
        issue = make_issue(code, message, severity=severity, detail=detail, resource=resource)
        key = self._key(issue)
        existing = self._index.get(key)
        if existing is not None:
            existing["count"] = existing.get("count", 1) + 1
            return existing
        if len(self._issues) >= self._max_issues:
            if issue["code"] not in FATAL_CODES:
                return None
            victim = next((entry for entry in reversed(self._issues) if entry["code"] not in FATAL_CODES), None)
            if victim is None:
                return None
            self._issues.remove(victim)
            del self._index[self._key(victim)]
        self._issues.append(issue)
        self._index[key] = issue
        return issue

    def has_code(self, code):
        return any(issue["code"] == code for issue in self._issues)

    def messages(self):
        return {issue["message"] for issue in self._issues}

    def to_list(self):
        return [dict(issue) for issue in self._issues]


def describe_rna_properties(rna_properties):
    """Converts bpy RNA property collection into plain dicts.

    ``rna_properties`` is an iterable of objects exposing ``identifier``,
    ``type``, ``is_enum_flag`` and ``enum_items`` (each with ``identifier``).
    """
    described = {}
    for prop in rna_properties:
        identifier = getattr(prop, "identifier", None)
        if not identifier or identifier == "rna_type":
            continue
        prop_type = getattr(prop, "type", None)
        entry = {"type": prop_type, "enum_items": None, "is_enum_flag": False}
        if prop_type == "ENUM":
            items = {item.identifier for item in getattr(prop, "enum_items", [])}
            # Enums with dynamic item callbacks (e.g. export_format) expose no
            # static items through the RNA type; None means "cannot validate".
            entry["enum_items"] = items or None
            entry["is_enum_flag"] = bool(getattr(prop, "is_enum_flag", False))
        described[identifier] = entry
    return described


_TYPE_CHECKS = {
    "BOOLEAN": lambda value: isinstance(value, bool),
    "INT": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "FLOAT": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "STRING": lambda value: isinstance(value, str),
}


def filter_exporter_options(options, properties, known_broken=None):
    """Validates exporter options against described RNA properties.

    Returns ``(accepted, dropped)``. ``dropped`` is a list of
    ``{"name", "value", "reason", "known"}`` where ``known`` is True for
    options dropped because they are listed in ``known_broken`` (expected,
    not user-facing) and False for options the installed exporter does not
    support (reported as EXPORTER_OPTION_UNSUPPORTED).
    """
    known_broken = KNOWN_BROKEN_OPTIONS if known_broken is None else known_broken
    accepted = {}
    dropped = []
    for name, value in (options or {}).items():
        if name in ("filepath", "rna_type"):
            dropped.append({"name": name, "value": value, "reason": "reserved option", "known": False})
            continue
        if name in known_broken:
            dropped.append({"name": name, "value": value, "reason": known_broken[name], "known": True})
            continue
        prop = properties.get(name)
        if prop is None:
            dropped.append({"name": name, "value": value, "reason": "not supported by this Blender exporter", "known": False})
            continue
        prop_type = prop.get("type")
        if prop_type == "ENUM":
            items = prop.get("enum_items")
            if items is None:
                if prop.get("is_enum_flag") and isinstance(value, (list, tuple, set)):
                    accepted[name] = set(value)
                elif isinstance(value, str):
                    accepted[name] = value
                else:
                    dropped.append({"name": name, "value": value, "reason": "unsupported enum value", "known": False})
                continue
            if prop.get("is_enum_flag"):
                values = set(value) if isinstance(value, (list, tuple, set)) else None
                if values is None or not values.issubset(items):
                    dropped.append({"name": name, "value": value, "reason": "unsupported enum value", "known": False})
                    continue
                accepted[name] = values
                continue
            if not isinstance(value, str) or value not in items:
                dropped.append({"name": name, "value": value, "reason": "unsupported enum value", "known": False})
                continue
            accepted[name] = value
            continue
        check = _TYPE_CHECKS.get(prop_type)
        if check is not None and not check(value):
            dropped.append({"name": name, "value": value, "reason": "wrong value type (expected %s)" % prop_type, "known": False})
            continue
        accepted[name] = value
    return accepted, dropped


def validate_glb_header(path):
    """Validates a GLB 2.0 header. Returns ``(ok, error_message, info)``."""
    try:
        size = os.path.getsize(path)
    except OSError as exc:
        return False, "GLB file is missing: %s" % exc, None
    if size < GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES:
        return False, "GLB file is too small (%d bytes)" % size, None
    with open(path, "rb") as handle:
        head = handle.read(GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES)
    magic, version, length = struct.unpack_from("<III", head, 0)
    if magic != GLB_MAGIC:
        return False, "Missing glTF magic header", None
    if version != GLB_VERSION:
        return False, "Unsupported GLB version %d" % version, None
    if length != size:
        return False, "GLB declared length %d does not match file size %d" % (length, size), None
    chunk_length, chunk_type = struct.unpack_from("<II", head, GLB_HEADER_BYTES)
    if chunk_type != GLB_CHUNK_JSON:
        return False, "First GLB chunk is not JSON", None
    if GLB_HEADER_BYTES + GLB_CHUNK_HEADER_BYTES + chunk_length > size:
        return False, "GLB JSON chunk exceeds file size", None
    return True, None, {"version": version, "length": length, "jsonChunkLength": chunk_length}


def write_json_atomic(path, data):
    """Writes JSON to ``path`` atomically (temp file in same dir + fsync + replace)."""
    directory = os.path.dirname(os.path.abspath(path)) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".report-", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2, default=_json_default)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def _json_default(value):
    if isinstance(value, (set, frozenset)):
        return sorted(value)
    return str(value)


_PATH_SEPARATORS = ("\\", "/")


def is_network_path(path):
    r"""True for UNC (``\\host\share``), device (``\\?\``) and ``//host`` paths.

    Touching these can trigger SMB authentication against a model-chosen host.
    """
    return isinstance(path, str) and len(path) >= 2 and path[0] in _PATH_SEPARATORS and path[1] in _PATH_SEPARATORS


def make_dependency(path):
    """Fingerprints an external dependency path: existence, mtime (ms) and size.

    Network paths are recorded without any filesystem access.
    """
    if is_network_path(path):
        return {"path": path, "exists": False, "network": True, "mtimeMs": None, "size": None}
    normalized = os.path.normpath(path)
    try:
        stat = os.stat(normalized)
    except OSError:
        return {"path": normalized, "exists": False, "mtimeMs": None, "size": None}
    return {"path": normalized, "exists": True, "mtimeMs": stat.st_mtime_ns / 1e6, "size": stat.st_size}


class DependencyList:
    """Deduplicated list of dependency fingerprints (case-insensitive on Windows)."""

    def __init__(self):
        self._items = {}

    def add(self, path):
        if not path:
            return None
        dependency = make_dependency(path)
        key = os.path.normcase(dependency["path"])
        self._items.setdefault(key, dependency)
        return self._items[key]

    def to_list(self):
        return list(self._items.values())


def parse_job_args(argv):
    """Returns the job path from ``argv`` (``... -- --job <path>``) or raises ValueError."""
    if "--" not in argv:
        raise ValueError("missing '--' argument separator")
    script_args = argv[argv.index("--") + 1:]
    if len(script_args) != 2 or script_args[0] != "--job" or not script_args[1]:
        raise ValueError("expected arguments: -- --job <job.json>")
    return script_args[1]


REQUIRED_JOB_KEYS = ("input", "outputGlb", "reportJson", "exporterOptions")


def load_job(path):
    """Loads and validates the job JSON written by the Node runner."""
    with open(path, "r", encoding="utf-8") as handle:
        job = json.load(handle)
    if not isinstance(job, dict):
        raise ValueError("job file must contain a JSON object")
    for key in REQUIRED_JOB_KEYS:
        if key not in job:
            raise ValueError("job file is missing '%s'" % key)
    for key in ("input", "outputGlb", "reportJson"):
        if not isinstance(job[key], str) or not job[key]:
            raise ValueError("job '%s' must be a non-empty string" % key)
    if not isinstance(job["exporterOptions"], dict):
        raise ValueError("job 'exporterOptions' must be an object")
    return job


def new_report(blender_version=None):
    return {
        "reportVersion": REPORT_VERSION,
        "scriptVersion": SCRIPT_VERSION,
        "blenderVersion": blender_version,
        "status": "failed",
        "issues": [],
        "dependencies": [],
        "droppedOptions": [],
        "stats": {},
    }


def format_version(version_tuple):
    try:
        return ".".join(str(int(part)) for part in version_tuple)
    except (TypeError, ValueError):
        return None


def is_newer_version(file_version, app_version):
    """True when a .blend file version tuple is newer than the running Blender (major, minor)."""
    try:
        return tuple(file_version[:2]) > tuple(app_version[:2])
    except TypeError:
        return False


UDIM_TOKEN = "<UDIM>"


def expand_udim_paths(path, tile_numbers):
    """Expands a ``<UDIM>`` template path into concrete tile paths."""
    if UDIM_TOKEN not in path:
        return [path]
    return [path.replace(UDIM_TOKEN, str(number)) for number in tile_numbers]
