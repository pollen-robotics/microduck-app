import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const items = new Map();
globalThis.localStorage = {
  getItem: (k) => (items.has(k) ? items.get(k) : null),
  setItem: (k, v) => items.set(k, String(v)),
  removeItem: (k) => items.delete(k),
};

// Compile the real module; it imports nothing.
const source = readFileSync(new URL('../src/robot/appUpdate.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { ASK_EVERY_MS, findAppUpdate, isOlder, platformOf, skipAppUpdate, updateFrom } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const file = {
  ios: { latest: '0.12.0', minimum: '0.10.0', url: 'https://apps.apple.com/app/id1' },
  android: { latest: '0.11.0', url: 'https://play.google.com/store/apps/details?id=x' },
};

/** A network that answers `body`, or is not there; counts what it is asked. */
function network(body) {
  const net = { asked: 0 };
  globalThis.fetch = async () => {
    net.asked++;
    if (body === undefined) throw new TypeError('offline');
    return { ok: true, json: async () => body };
  };
  return net;
}

test('versions compare as numbers, and only whole ones', () => {
  assert.equal(isOlder('0.9.4', '0.10.0'), true);
  assert.equal(isOlder('0.11.0', '0.11.0'), false);
  assert.equal(isOlder('1.0.0', '0.99.9'), false);
  assert.equal(isOlder('0.11.0', 'soon'), false);
});

test('each phone has its store, a desktop none', () => {
  assert.equal(platformOf('Mozilla/5.0 (Linux; Android 15; Pixel 8)'), 'android');
  assert.equal(platformOf('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)'), 'ios');
  assert.equal(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), 'ios');
  assert.equal(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), null);
});

test('each platform is told about its own version', () => {
  assert.equal(updateFrom(file, 'ios', '0.11.0').version, '0.12.0');
  assert.equal(updateFrom(file, 'ios', '0.11.0').store, 'App Store');
  assert.equal(updateFrom(file, 'android', '0.11.0'), null);
});

test('below the minimum is required', () => {
  assert.equal(updateFrom(file, 'ios', '0.11.0').required, false);
  assert.equal(updateFrom(file, 'ios', '0.9.4').required, true);
});

test('only a link to the store is offered', () => {
  const to = (url) => updateFrom({ ios: { latest: '9.0.0', url } }, 'ios', '0.11.0');
  assert.equal(to('https://example.com/'), null);
  assert.equal(to('http://apps.apple.com/app/id1'), null);
  assert.equal(to('https://apps.apple.com.example.com/'), null);
  assert.equal(to('https://testflight.apple.com/join/x').store, 'TestFlight');
});

test('a file that makes no sense says nothing', () => {
  for (const odd of [null, [], 'x', {}, { ios: null }, { ios: { latest: 1 } }])
    assert.equal(updateFrom(odd, 'ios', '0.11.0'), null);
});

test('the file is asked for once a day', async () => {
  items.clear();
  const net = network(file);
  await findAppUpdate('ios', '0.11.0', 1000);
  assert.equal((await findAppUpdate('ios', '0.11.0', 2000)).version, '0.12.0');
  assert.equal(net.asked, 1);
  await findAppUpdate('ios', '0.11.0', 1000 + ASK_EVERY_MS);
  assert.equal(net.asked, 2);
});

test('offline says nothing, and asks again next time', async () => {
  items.clear();
  network(undefined);
  assert.equal(await findAppUpdate('ios', '0.11.0', 1000), null);
  network(file);
  assert.equal((await findAppUpdate('ios', '0.11.0', 2000)).version, '0.12.0');
});

test('"Not now" is for that version, and not for a required one', async () => {
  items.clear();
  network(file);
  skipAppUpdate('0.12.0');
  assert.equal(await findAppUpdate('ios', '0.11.0', 1000), null);
  assert.equal((await findAppUpdate('ios', '0.9.4', 1000)).required, true);
  items.clear();
  skipAppUpdate('0.11.5');
  assert.equal((await findAppUpdate('ios', '0.11.0', 1000)).version, '0.12.0');
});
