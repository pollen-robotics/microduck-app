import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Compile the real rule, with its one import stubbed: no PIN error here.
const source = readFileSync(new URL('../src/robot/reach.ts', import.meta.url), 'utf8').replace(
  "import { isPinError } from './api';",
  'const isPinError = (e: unknown) => false;',
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
globalThis.navigator ??= { userAgent: '' };
const { causeOf } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const silent = { scan_error: null, seen: null, in_use: false, connect_error: null };

test('a duck heard only as busy is held by something else, not missing', () => {
  assert.equal(causeOf({ ...silent, in_use: true }), 'held');
  assert.equal(causeOf(silent), 'not-seen');
});

test('Bluetooth off comes before anything the sweep could say', () => {
  assert.equal(causeOf({ ...silent, scan_error: 'off', in_use: true }), 'bluetooth');
});
