import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Compile the real rule, with `modeIsOn` (its one import with a body) inlined
// from api.ts's own source so the two cannot drift apart unnoticed.
const api = readFileSync(new URL('../src/robot/api.ts', import.meta.url), 'utf8');
const modeIsOn = api.match(/export function modeIsOn[\s\S]*?\n}\n/)[0];
const source = readFileSync(new URL('../src/robot/games.ts', import.meta.url), 'utf8')
  .replace(/import type .*\n/, '')
  .replace(/import \{ modeIsOn \} from '\.\/api';\n/, '')
  .concat('\n', modeIsOn.replace('RobotState | null', 'any').replace('mode: PlayMode', 'mode: string'));
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { gameOf, gameOfState, switches, switchesBlind } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

test('a new game switches the one that was on off first, like a mode tag', () => {
  assert.deepEqual(switches('autonomous', 'laser'), [
    { mode: 'autonomous', on: false },
    { mode: 'laser', on: true },
  ]);
});

test('the game that is on, tapped, goes off and nothing comes on', () => {
  assert.deepEqual(switches('theremin', null), [{ mode: 'theremin', on: false }]);
});

test('nothing on: just the new one', () => {
  assert.deepEqual(switches(null, 'soccer_auto'), [{ mode: 'soccer_auto', on: true }]);
});

test('the duck on its own wins over the laser it turned on itself', () => {
  assert.equal(gameOf({ mode: 'walk', autonomous: true, laser: true }), 'autonomous');
  assert.equal(gameOfState({ autonomous: {}, laser: {} }), 'autonomous');
});

test('robot.mode, read', () => {
  assert.equal(gameOf({ mode: 'walk' }), null);
  assert.equal(gameOf({ mode: 'walk', soccer: { active: true } }), 'soccer_auto');
  assert.equal(gameOf({ mode: 'walk', theremin: true, flashlight: true }), 'theremin');
  assert.equal(gameOf(null), null);
});

test('a robot that cannot say what is on gets every other game switched off', () => {
  assert.deepEqual(switchesBlind('laser'), [
    { mode: 'soccer_auto', on: false },
    { mode: 'autonomous', on: false },
    { mode: 'theremin', on: false },
    { mode: 'laser', on: true },
  ]);
});
