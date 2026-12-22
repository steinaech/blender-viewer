import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ByteRingBuffer } from '../../../src/main/util/ring-buffer.js';
import { createLineSplitter } from '../../../src/main/util/line-splitter.js';
import { createLimiter } from '../../../src/main/util/limiter.js';
import { renameWithRetry, writeJsonAtomic } from '../../../src/main/util/atomic-write.js';
import { checkGlbHeader, readGlbJson, validateGlbFile } from '../../../src/main/util/glb-header.js';
import { makeGlb } from '../../helpers/gltf-fixtures.js';
import { makeTmpDir } from '../../helpers/tmp-dir.js';

const retry = { retryCount: 3, retryDelayMs: 1 };

test('ByteRingBuffer keeps only the newest bytes', () => {
  const ring = new ByteRingBuffer(8);
  ring.push('hello ');
  ring.push('world');
  assert.equal(ring.toString(), 'lo world');
  ring.push('0123456789abc');
  assert.equal(ring.toString(), '6789abc'.padStart(8, '5'));
  assert.ok(ring.droppedBytes > 0);
  assert.throws(() => new ByteRingBuffer(0), RangeError);
});

test('line splitter handles partial chunks and CRLF', () => {
  const lines = [];
  const splitter = createLineSplitter((line) => lines.push(line));
  splitter.push('one\r\ntw');
  splitter.push('o\nthr');
  splitter.flush();
  assert.deepEqual(lines, ['one', 'two', 'thr']);
});

test('limiter bounds concurrency', async () => {
  const limit = createLimiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 8 }, () =>
      limit(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
      })
    )
  );
  assert.equal(peak, 2);
});

test('renameWithRetry retries transient EPERM/EBUSY then succeeds', async () => {
  let calls = 0;
  const rename = async () => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('busy'), { code: calls === 1 ? 'EPERM' : 'EBUSY' });
  };
  await renameWithRetry('a', 'b', retry, { rename });
  assert.equal(calls, 3);
  await assert.rejects(renameWithRetry('a', 'b', retry, { rename: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } }));
});

test('writeJsonAtomic writes and leaves no temp files', async () => {
  const tmp = await makeTmpDir();
  try {
    const file = path.join(tmp.dir, 'nested', 'a.json');
    await writeJsonAtomic(file, { a: 1 }, retry);
    await writeJsonAtomic(file, { a: 2 }, retry);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { a: 2 });
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['a.json']);
  } finally {
    await tmp.cleanup();
  }
});

test('GLB header validation', async () => {
  const glb = makeGlb({ asset: { version: '2.0' } }, Buffer.alloc(4));
  assert.equal(checkGlbHeader(glb.subarray(0, 20), glb.length).ok, true);
  assert.equal(checkGlbHeader(glb.subarray(0, 20), glb.length + 1).ok, false);
  const badMagic = Buffer.from(glb);
  badMagic.write('nope', 0);
  assert.match(checkGlbHeader(badMagic.subarray(0, 20), glb.length).error, /magic/);
  const tmp = await makeTmpDir();
  try {
    const file = path.join(tmp.dir, 'a.glb');
    await fs.writeFile(file, glb);
    assert.equal((await validateGlbFile(file)).ok, true);
    assert.deepEqual(await readGlbJson(file), { asset: { version: '2.0' } });
    assert.equal((await validateGlbFile(path.join(tmp.dir, 'missing.glb'))).ok, false);
  } finally {
    await tmp.cleanup();
  }
});
