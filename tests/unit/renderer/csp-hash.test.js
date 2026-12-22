import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const html = readFileSync(new URL('../../../src/renderer/index.html', import.meta.url), 'utf8');
test('CSP pins the exact import map and only permits the required sources', () => {
  const [, source] = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const hash = createHash('sha256').update(source).digest('base64');
  const [, policy] = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.equal(policy, `default-src 'none'; script-src 'self' 'sha256-${hash}'; style-src 'self'; img-src 'self' asset: data: blob:; connect-src 'self' asset: data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'`);
  assert.doesNotMatch(html, /unsafe-inline|wasm-unsafe-eval|unsafe-eval/);
  assert.deepEqual(JSON.parse(source).imports, {
    three: '/vendor/three/build/three.module.js', 'three/addons/': '/vendor/three/addons/'
  });
});
