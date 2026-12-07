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
const source = readFileSync(new URL('../src/robot/colours.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { COLOURS, duckColour, setDuckColour } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

test('a duck never asked has no colour', () => {
  items.clear();
  assert.equal(duckColour({ serial: 'S1', address: 'AA' }), null);
});

test('a colour is kept by serial, whatever the address', () => {
  items.clear();
  setDuckColour({ serial: 'S1', address: 'AA' }, 'sky');
  assert.equal(duckColour({ serial: 'S1', address: 'BB' }), 'sky');
  assert.equal(duckColour({ serial: 'S2', address: 'CC' }), null);
});

test('a duck with no serial is kept by address', () => {
  items.clear();
  setDuckColour({ serial: null, address: 'AA' }, 'graphite');
  assert.equal(duckColour({ address: 'AA' }), 'graphite');
});

test('a duck heard nearby, with only its address, is found', () => {
  items.clear();
  setDuckColour({ serial: 'S1', address: 'AA' }, 'sky');
  assert.equal(duckColour({ address: 'AA' }), 'sky');
});

test('a colour said before the serial was known is still found', () => {
  items.clear();
  setDuckColour({ address: 'AA' }, 'cream');
  assert.equal(duckColour({ serial: 'S1', address: 'AA' }), 'cream');
});

test('each duck keeps its own', () => {
  items.clear();
  setDuckColour({ serial: 'S1', address: 'AA' }, 'lavender');
  setDuckColour({ serial: 'S2', address: 'BB' }, 'sky');
  assert.equal(duckColour({ serial: 'S1', address: 'AA' }), 'lavender');
  assert.equal(duckColour({ serial: 'S2', address: 'BB' }), 'sky');
});

test('a stored value that is not a colour reads as none', () => {
  items.clear();
  items.set('microduck.colours', JSON.stringify({ S1: 'orange' }));
  assert.equal(duckColour({ serial: 'S1', address: 'AA' }), null);
  items.set('microduck.colours', 'not json');
  assert.equal(duckColour({ serial: 'S1', address: 'AA' }), null);
});

test('there are the four shells', () => {
  assert.deepEqual([...COLOURS].sort(), ['cream', 'graphite', 'lavender', 'sky']);
});
