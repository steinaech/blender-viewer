import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseOpenFolderArg } from '../../../src/main/cli-args.js';

const CWD = path.resolve('C:\\workspace');

test('parses --open-folder=<path> in packaged mode and normalizes trailing dot', () => {
  assert.equal(
    parseOpenFolderArg(['Blender Viewer.exe', '--allow-file-access-from-files', '--open-folder=E:\\Models\\Props\\.'], { isPackaged: true, cwd: CWD }),
    path.resolve('E:\\Models\\Props')
  );
  assert.equal(
    parseOpenFolderArg(['Blender Viewer.exe', '--open-folder=E:\\\\.'], { isPackaged: true, cwd: CWD }),
    path.resolve('E:\\')
  );
});

test('preserves = characters and spaces in --open-folder=<path>', () => {
  assert.equal(
    parseOpenFolderArg(['Blender Viewer.exe', '--open-folder=E:\\My Models\\a=b\\.'], { isPackaged: true, cwd: CWD }),
    path.resolve('E:\\My Models\\a=b')
  );
});

test('parses --open-folder <path> in dev mode skipping electron entry point', () => {
  assert.equal(
    parseOpenFolderArg(['electron.exe', '.', '--open-folder', 'models/sub'], { isPackaged: false, cwd: CWD }),
    path.resolve(CWD, 'models/sub')
  );
});

test('parses bare positional path and respects -- terminator', () => {
  assert.equal(
    parseOpenFolderArg(['Blender Viewer.exe', '--some-flag', 'E:\\Assets'], { isPackaged: true, cwd: CWD }),
    path.resolve('E:\\Assets')
  );
  assert.equal(
    parseOpenFolderArg(['Blender Viewer.exe', '--', '-weird-folder'], { isPackaged: true, cwd: CWD }),
    path.resolve(CWD, '-weird-folder')
  );
});

test('returns null when no folder or empty value is provided', () => {
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe'], { isPackaged: true, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['electron.exe', '.'], { isPackaged: false, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe', '--allow-file-access-from-files'], { isPackaged: true, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe', '--open-folder='], { isPackaged: true, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe', '--open-folder'], { isPackaged: true, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe', '--open-folder', '   '], { isPackaged: true, cwd: CWD }), null);
  assert.equal(parseOpenFolderArg(['Blender Viewer.exe', '--open-folder', '--'], { isPackaged: true, cwd: CWD }), null);
});
