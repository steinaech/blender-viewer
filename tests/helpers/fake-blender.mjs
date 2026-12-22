#!/usr/bin/env node
/**
 * Fake Blender used by blender-runner/conversion unit tests.
 * Invoked as: node fake-blender.mjs --background ... --python <script> -- --job <job.json>
 * Behaviour is controlled by `job.fake`:
 *   { mode: 'ok' | 'fail' | 'crash' | 'hang' | 'spam' | 'no-report' | 'spawn-child', exitCode?, stderr?, stdoutLines? }
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
const jobPath = args[args.indexOf('--job') + 1];
const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
const fake = job.fake ?? { mode: 'ok' };
const prefix = job.progressPrefix ?? '@@BV_PROGRESS ';
const HANG_MS = 600000;
const SPAM_BYTES = 256 * 1024;

const VALID_GLB = (() => {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }).padEnd(28, ' '));
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + json.length, 8);
  head.writeUInt32LE(json.length, 12);
  head.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([head, json]);
})();

function report(status, issues = []) {
  fs.writeFileSync(
    job.reportJson,
    JSON.stringify({
      reportVersion: 1,
      scriptVersion: '1',
      blenderVersion: '5.3.0',
      status,
      issues,
      dependencies: fake.dependencies ?? [],
      droppedOptions: [],
      stats: {}
    })
  );
}

for (const stage of ['opening', 'auditing', 'exporting']) process.stdout.write(`${prefix}${stage}\n`);
for (const line of fake.stdoutLines ?? []) process.stdout.write(`${line}\n`);
if (fake.stderr) process.stderr.write(fake.stderr);

switch (fake.mode) {
  case 'hang':
    setTimeout(() => {}, HANG_MS);
    break;
  case 'spawn-child': {
    const grandchild = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${HANG_MS})`], { stdio: 'ignore' });
    fs.writeFileSync(`${jobPath}.child-pid`, String(grandchild.pid));
    setTimeout(() => {}, HANG_MS);
    break;
  }
  case 'spam':
    process.stdout.write('x'.repeat(SPAM_BYTES) + '\n');
    process.stderr.write('e'.repeat(SPAM_BYTES) + '\n');
    fs.writeFileSync(job.outputGlb, VALID_GLB);
    report('ok');
    process.stdout.write(`${prefix}finalizing\n`);
    break;
  case 'fail':
    report('failed', fake.issues ?? [{ code: 'EXPORT_FAILED', message: 'boom' }]);
    process.exitCode = fake.exitCode ?? 4;
    break;
  case 'crash':
    process.exitCode = fake.exitCode ?? 1;
    break;
  case 'no-report':
    process.exitCode = 0;
    break;
  case 'bad-glb':
    fs.writeFileSync(job.outputGlb, Buffer.from('not a glb at all, sorry'));
    report('ok');
    break;
  default:
    fs.writeFileSync(job.outputGlb, VALID_GLB);
    report('ok', fake.issues ?? []);
    process.stdout.write(`${prefix}finalizing\n`);
}
