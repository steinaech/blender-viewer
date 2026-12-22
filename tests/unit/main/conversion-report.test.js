import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLogLine, compileLogFilters, interpretConversion, isValidReport } from '../../../src/main/services/conversion-report.js';
import { ISSUE_CATALOG, LOG_FILTERS } from '../../helpers/config.js';

const filters = compileLogFilters(LOG_FILTERS);
const baseRun = { exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: '', stderr: '', pid: 1 };
const report = (status, issues = [], extra = {}) => ({
  reportVersion: 1,
  scriptVersion: '1',
  blenderVersion: '5.3.0',
  status,
  issues,
  dependencies: [{ path: 'C:\\t.png', exists: true, mtimeMs: 1, size: 2 }],
  droppedOptions: [],
  stats: { sceneCount: 1 },
  ...extra
});
const interpret = (input) => interpretConversion({ catalog: ISSUE_CATALOG, filters, maxIssues: 200, report: null, run: baseRun, ...input });

test('classifies real Blender 5.3 output lines', () => {
  assert.equal(classifyLogLine('Blender 5.3.0 (hash 02f0899d78e3 built 2026-11-10 01:33:43)', filters).kind, 'ignore');
  assert.equal(classifyLogLine('00:01.313  blend            | Read blend: "E:\\x.blend"', filters).kind, 'ignore');
  assert.equal(classifyLogLine('Blender quit', filters).kind, 'ignore');
  assert.equal(classifyLogLine('10:39:38 | WARNING: Cone: Could not calculate tangents.', filters).kind, 'warning');
  assert.equal(classifyLogLine('Warning: Cone: Could not calculate tangents.', filters).kind, 'warning');
  assert.equal(classifyLogLine('ERROR: Something broke', filters).kind, 'error');
  assert.equal(classifyLogLine('Traceback (most recent call last):', filters).kind, 'error');
  assert.equal(classifyLogLine('INFO Draco is available, use library at C:\\x.dll', filters).kind, 'other');
});

test('successful report maps issues through the catalog and dedupes log echoes', () => {
  const outcome = interpret({
    report: report('ok', [
      { code: 'EXPORT_WARNING', message: 'Cone: Could not calculate tangents. Please try to triangulate the mesh first.' },
      { code: 'MISSING_TEXTURE', message: 'Texture file not found', resource: '//tex.png', detail: 'Used by material(s): M' },
      { code: 'AUTOEXEC_BLOCKED', message: 'Scripts disabled' }
    ]),
    run: {
      ...baseRun,
      stdout: [
        '10:39:38 | WARNING: Cone: Could not calculate tangents. Please try to triangulate the mesh first.',
        'Warning: Cone: Could not calculate tangents. Please try to triangulate the mesh first.',
        'Warning: Unrelated blender warning',
        'Warning: Unrelated blender warning',
        'Blender quit'
      ].join('\n'),
      stderr: 'some harmless noise\n'
    }
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(
    outcome.issues.map((issue) => [issue.code, issue.severity, issue.count ?? 1]),
    [
      ['EXPORT_WARNING', 'warning', 1],
      ['MISSING_TEXTURE', 'warning', 1],
      ['BLENDER_LOG', 'warning', 2],
      ['AUTOEXEC_BLOCKED', 'info', 1]
    ]
  );
  assert.equal(outcome.issues[1].source, 'exporter');
  assert.equal(outcome.dependencies.length, 1);
  assert.equal(outcome.blenderVersion, '5.3.0');
});

test('failed report sorts errors first and suppresses duplicate traceback logs', () => {
  const outcome = interpret({
    report: report('failed', [
      { code: 'MISSING_TEXTURE', message: 'gone' },
      { code: 'EXPORT_FAILED', message: 'glTF exporter raised an error', detail: 'Traceback...' }
    ]),
    run: { ...baseRun, exitCode: 4, stderr: 'Traceback (most recent call last):\n  File "x"\n' }
  });
  assert.equal(outcome.ok, false);
  assert.deepEqual(outcome.issues.map((issue) => issue.code), ['EXPORT_FAILED', 'MISSING_TEXTURE']);
});

test('missing report: exit 0 → CONVERSION_FAILED, non-zero → CONVERSION_CRASHED with stderr tail', () => {
  assert.equal(interpret({}).issues[0].code, 'CONVERSION_FAILED');
  const crashed = interpret({ run: { ...baseRun, exitCode: 3221225477, stderr: 'EXCEPTION_ACCESS_VIOLATION\nfatal thing\n' } });
  assert.equal(crashed.ok, false);
  const codes = crashed.issues.map((issue) => issue.code);
  assert.ok(codes.includes('CONVERSION_CRASHED'));
  assert.match(crashed.issues.find((issue) => issue.code === 'CONVERSION_CRASHED').detail, /fatal thing/);
});

test('timeout and spawn errors', () => {
  assert.equal(interpret({ run: { ...baseRun, timedOut: true, exitCode: 1 } }).issues[0].code, 'CONVERSION_TIMEOUT');
  assert.equal(interpret({ run: { ...baseRun, spawnError: 'ENOENT' } }).issues[0].code, 'CONVERSION_FAILED');
});

test('malformed reports are treated as missing', () => {
  assert.equal(isValidReport({ reportVersion: 2, status: 'ok', issues: [], dependencies: [] }), false);
  assert.equal(isValidReport({ reportVersion: 1, status: 'weird', issues: [], dependencies: [] }), false);
  const outcome = interpret({ report: { garbage: true }, run: { ...baseRun, exitCode: 9 } });
  assert.equal(outcome.issues[0].code, 'CONVERSION_CRASHED');
});

test('report exit mismatch: status ok but non-zero exit fails', () => {
  const outcome = interpret({ report: report('ok'), run: { ...baseRun, exitCode: 4 } });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.issues[0].code, 'CONVERSION_FAILED');
});

test('unknown report codes keep their severity; maxIssues caps the list', () => {
  const unknown = interpret({ report: report('ok', [{ code: 'NEW_CODE', message: 'x', severity: 'error' }]) });
  assert.equal(unknown.issues[0].severity, 'error');
  const many = interpretConversion({
    catalog: ISSUE_CATALOG,
    filters,
    maxIssues: 3,
    report: report('ok', Array.from({ length: 10 }, (_, index) => ({ code: 'EXPORT_WARNING', message: `w${index}` }))),
    run: baseRun
  });
  assert.equal(many.issues.length, 3);
});

test('fatal errors are never crowded out by the issue cap', () => {
  const outcome = interpretConversion({
    catalog: ISSUE_CATALOG,
    filters,
    maxIssues: 2,
    report: report('failed', [
      { code: 'EXPORT_WARNING', message: 'w1' },
      { code: 'EXPORT_WARNING', message: 'w2' },
      { code: 'EXPORT_FAILED', message: 'fatal' }
    ]),
    run: { ...baseRun, exitCode: 4 }
  });
  assert.equal(outcome.issues.length, 2);
  assert.equal(outcome.issues[0].code, 'EXPORT_FAILED');
});
