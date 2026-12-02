import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Compile the real rule; it imports nothing.
const source = readFileSync(new URL('../src/robot/naming.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { NAME_MAX, cleanName, isGoodName } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

test('plain names go through untouched', () => {
  for (const name of ['Quackers', 'duck-c51b', "Pierre's duck", 'R2_D2 v3']) {
    assert.deepEqual(cleanName(name), { name, dropped: false });
    assert.ok(isGoodName(name), name);
  }
});

test('emoji, accents and symbols are left out, and that is reported', () => {
  assert.deepEqual(cleanName('Rémi 🦆!'), { name: 'Rmi ', dropped: true });
  assert.deepEqual(cleanName('a\nb\tc'), { name: 'abc', dropped: true });
  assert.ok(!isGoodName('Rémi'));
  assert.ok(!isGoodName('duck<script>'));
});

test("the apostrophe iOS types is the plain one, not a refusal", () => {
  assert.deepEqual(cleanName('Pierre’s'), { name: "Pierre's", dropped: false });
});

test('runs of spaces become one', () => {
  assert.equal(cleanName('big   duck').name, 'big duck');
});

test('nothing longer than the robot keeps', () => {
  const { name, dropped } = cleanName('x'.repeat(NAME_MAX + 5));
  assert.equal(name.length, NAME_MAX);
  assert.ok(dropped);
});

test('blank is not a name', () => {
  assert.ok(!isGoodName('   '));
});
