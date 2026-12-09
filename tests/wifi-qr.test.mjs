import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Compile the real parser; it imports nothing.
const source = readFileSync(new URL('../src/robot/wifiQr.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { wifiQrOf } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

test('a router sticker: name, password, WPA', () => {
  assert.deepEqual(wifiQrOf('WIFI:T:WPA;S:Pollen Office;P:quack-1234;;'), {
    ssid: 'Pollen Office',
    password: 'quack-1234',
    security: 'WPA',
    hidden: false,
  });
});

test('fields in any order, and a hidden network', () => {
  assert.deepEqual(wifiQrOf('WIFI:S:Lab;H:true;P:pw;T:WPA;;'), {
    ssid: 'Lab',
    password: 'pw',
    security: 'WPA',
    hidden: true,
  });
});

test('escaped ; , : and \\ in a name or a password', () => {
  const qr = wifiQrOf('WIFI:T:WPA;S:Duck\\;Pond;P:a\\:b\\,c\\\\d\\";;');
  assert.equal(qr.ssid, 'Duck;Pond');
  assert.equal(qr.password, 'a:b,c\\d"');
});

test('an open network has no password', () => {
  const qr = wifiQrOf('WIFI:T:nopass;S:Guest;;');
  assert.equal(qr.security, 'NOPASS');
  assert.equal(qr.password, '');
});

test('anything else is not a Wi-Fi code', () => {
  assert.equal(wifiQrOf('md1:duck-ccf2:' + 'ab'.repeat(32)), null);
  assert.equal(wifiQrOf('https://pollen-robotics.com'), null);
  assert.equal(wifiQrOf('WIFI:T:WPA;P:nossid;;'), null);
});
