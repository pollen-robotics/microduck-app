import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// A localStorage for node, emptied before each test.
const items = new Map();
globalThis.localStorage = {
  getItem: (k) => (items.has(k) ? items.get(k) : null),
  setItem: (k, v) => items.set(k, String(v)),
  removeItem: (k) => items.delete(k),
};

// Compile the real module; it imports nothing.
const source = readFileSync(new URL('../src/robot/place.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { RESUME_WITHIN_MS, forgetPlace, keepPlace, lastPlace, stampPlace } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const place = { robot: { name: 'Ducky', address: 'AA' }, page: 'wifi', trail: ['settings'] };

test('a place just left is resumed', () => {
  items.clear();
  keepPlace(place);
  assert.deepEqual({ ...lastPlace(), at: undefined }, { ...place, at: undefined });
});

test('a place left too long ago is not', () => {
  items.clear();
  keepPlace(place);
  assert.equal(lastPlace(Date.now() + RESUME_WITHIN_MS + 1), null);
});

test('going to the background restarts the clock', () => {
  items.clear();
  items.set('microduck.place', JSON.stringify({ ...place, at: Date.now() - RESUME_WITHIN_MS }));
  assert.equal(lastPlace(), null);
  stampPlace();
  assert.notEqual(lastPlace(), null);
});

test('a place kept by the app before the clock was added is not resumed', () => {
  items.clear();
  items.set('microduck.place', JSON.stringify(place));
  assert.equal(lastPlace(), null);
});

test('forgetting and stamping nothing leave nothing', () => {
  items.clear();
  keepPlace(place);
  forgetPlace();
  stampPlace();
  assert.equal(lastPlace(), null);
});
