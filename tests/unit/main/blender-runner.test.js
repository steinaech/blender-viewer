import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BlenderRunner, buildBlenderArgs } from '../../../src/main/services/blender-runner.js';
import { APP_CONFIG, FAKE_BLENDER } from '../../helpers/config.js';
import { makeTmpDir } from '../../helpers/tmp-dir.js';

const LONG_TIMEOUT_MS = 30000;

function makeRunner(overrides = {}) {
  return new BlenderRunner({ ...APP_CONFIG.blender, ...overrides }, { argsPrefix: [FAKE_BLENDER] });
}

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withJob(fake, fn) {
  const tmp = await makeTmpDir();
  try {
    const job = {
      input: path.join(tmp.dir, 'in.blend'),
      outputGlb: path.join(tmp.dir, 'out.glb'),
      reportJson: path.join(tmp.dir, 'report.json'),
      exporterOptions: {},
      fake
    };
    await fn({ job, jobPath: path.join(tmp.dir, 'job.json'), dir: tmp.dir });
  } finally {
    await tmp.cleanup();
  }
}

test('buildBlenderArgs uses the hardened headless command line', () => {
  assert.deepEqual(buildBlenderArgs('s.py', 'j.json'), [
    '--background',
    '--factory-startup',
    '--disable-autoexec',
    '--python-exit-code',
    '9',
    '--python',
    's.py',
    '--',
    '--job',
    'j.json'
  ]);
});

test('streams progress, strips progress lines and reports exit code', async () => {
  await withJob({ mode: 'ok', stdoutLines: ['hello'] }, async ({ job, jobPath }) => {
    const stages = [];
    const result = await makeRunner().run({
      blenderPath: process.execPath,
      scriptPath: 'export_glb.py',
      jobPath,
      job,
      timeoutMs: LONG_TIMEOUT_MS,
      onProgress: (stage) => stages.push(stage)
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(stages, ['opening', 'auditing', 'exporting', 'finalizing']);
    assert.match(result.stdout, /hello/);
    assert.doesNotMatch(result.stdout, /@@BV_PROGRESS/);
    const written = JSON.parse(await fs.readFile(jobPath, 'utf8'));
    assert.equal(written.progressPrefix, APP_CONFIG.blender.progressPrefix);
  });
});

test('bounds stdout/stderr with ring buffers', async () => {
  await withJob({ mode: 'spam' }, async ({ job, jobPath }) => {
    const result = await makeRunner({ stdoutBufferBytes: 1024, stderrBufferBytes: 512 }).run({
      blenderPath: process.execPath,
      scriptPath: 'x.py',
      jobPath,
      job,
      timeoutMs: LONG_TIMEOUT_MS
    });
    assert.ok(Buffer.byteLength(result.stdout) <= 1024);
    assert.ok(Buffer.byteLength(result.stderr) <= 512);
    assert.equal(result.exitCode, 0);
  });
});

test('timeout kills the process', async () => {
  await withJob({ mode: 'hang' }, async ({ job, jobPath }) => {
    const result = await makeRunner().run({ blenderPath: process.execPath, scriptPath: 'x.py', jobPath, job, timeoutMs: 300 });
    assert.equal(result.timedOut, true);
    assert.notEqual(result.exitCode, 0);
    assert.equal(isAlive(result.pid), false);
  });
});

test('abort kills the whole process tree (no orphan grandchildren)', async () => {
  await withJob({ mode: 'spawn-child' }, async ({ job, jobPath }) => {
    const controller = new AbortController();
    const childPidFile = `${jobPath}.child-pid`;
    const runPromise = makeRunner().run({
      blenderPath: process.execPath,
      scriptPath: 'x.py',
      jobPath,
      job,
      timeoutMs: LONG_TIMEOUT_MS,
      signal: controller.signal
    });
    let grandchildPid = null;
    for (let attempt = 0; attempt < 100 && grandchildPid === null; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      grandchildPid = await fs.readFile(childPidFile, 'utf8').then(Number, () => null);
    }
    assert.ok(grandchildPid, 'grandchild started');
    controller.abort();
    const result = await runPromise;
    assert.equal(result.aborted, true);
    assert.equal(isAlive(result.pid), false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(isAlive(grandchildPid), false, 'grandchild killed by taskkill /T');
  });
});

test('pre-aborted signal never spawns', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await makeRunner().run({ blenderPath: 'nope.exe', scriptPath: 'x', jobPath: 'x', job: {}, timeoutMs: 1, signal: controller.signal });
  assert.equal(result.aborted, true);
  assert.equal(result.pid, null);
});

test('spawn failure is reported, not thrown', async () => {
  await withJob({ mode: 'ok' }, async ({ job, jobPath, dir }) => {
    const runner = new BlenderRunner(APP_CONFIG.blender);
    const result = await runner.run({ blenderPath: path.join(dir, 'missing-blender.exe'), scriptPath: 'x.py', jobPath, job, timeoutMs: LONG_TIMEOUT_MS });
    assert.ok(result.spawnError);
  });
});

test('taskkill is available on this platform', { skip: process.platform !== 'win32' }, () => {
  assert.doesNotThrow(() => execFileSync('where', ['taskkill.exe'], { windowsHide: true }));
});

test('abort during job-file write never spawns Blender', async () => {
  await withJob({ mode: 'hang' }, async ({ job, jobPath }) => {
    const controller = new AbortController();
    let spawned = 0;
    const runner = new BlenderRunner(APP_CONFIG.blender, {
      spawn: /** @type {any} */ (() => {
        spawned += 1;
        throw new Error('should not spawn');
      })
    });
    const pending = runner.run({ blenderPath: process.execPath, scriptPath: 'x.py', jobPath, job, timeoutMs: LONG_TIMEOUT_MS, signal: controller.signal });
    controller.abort(); // lands while fs.writeFile is in flight
    const result = await pending;
    assert.equal(result.aborted, true);
    assert.equal(spawned, 0);
  });
});
