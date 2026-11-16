import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The PIN form opens when an error *is* one of two sentences the Rust session
// sends (`isPinError` in api.ts). They are written down twice, once per
// language, and a rewording that reached only one would turn "ask for the
// code" into an error on screen. This is the check that they still agree.
const rust = readFileSync(new URL('../src-tauri/src/session.rs', import.meta.url), 'utf8');
const ts = readFileSync(new URL('../src/robot/api.ts', import.meta.url), 'utf8');

function rustConst(name) {
  const found = rust.match(new RegExp(`pub const ${name}: &str = "((?:[^"\\\\]|\\\\.)*)";`));
  assert.ok(found, `${name} not found in session.rs`);
  return JSON.parse(`"${found[1]}"`);
}

function tsConst(name) {
  const found = ts.match(new RegExp(`export const ${name} = (['"])((?:(?!\\1).)*)\\1;`));
  assert.ok(found, `${name} not found in api.ts`);
  return found[2];
}

for (const name of ['PIN_NEEDED', 'PIN_WRONG']) {
  test(`${name} says the same thing in Rust and in the webview`, () => {
    assert.equal(tsConst(name), rustConst(name));
  });
}

test('neither says PIN to the person reading it', () => {
  for (const name of ['PIN_NEEDED', 'PIN_WRONG']) assert.doesNotMatch(rustConst(name), /PIN/);
});
