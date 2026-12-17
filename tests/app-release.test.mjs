import assert from 'node:assert/strict';
import test from 'node:test';
import { androidFrom, iosFrom, nextFile } from '../scripts/app-release.mjs';

const none = { ios: null, android: null };
const ios = { latest: '0.12.0', url: 'https://apps.apple.com/app/id1' };
const android = { latest: '0.11.0', url: 'https://play.google.com/store/apps/details?id=x' };

test('the App Store: its version, and a link with no country', () => {
  const app = { bundleId: 'com.pollen-robotics.microduck', version: '0.12.0', trackId: 1 };
  assert.deepEqual(iosFrom({ results: [app] }), ios);
  assert.throws(() => iosFrom({ resultCount: 0, results: [] }), /does not list/);
  assert.throws(() => iosFrom({ results: [{ ...app, version: undefined }] }), /no sense/);
});

test('Google Play: one version, or the page is not understood', () => {
  assert.equal(androidFrom('x,[[["0.11.0"]],[[[34]]]').latest, '0.11.0');
  assert.throws(() => androidFrom('<html>'), /found 0/);
  assert.throws(() => androidFrom('[[["0.11.0"]] [[["0.12.0"]]'), /found 2/);
});

test('each store moves on its own', () => {
  assert.deepEqual(nextFile({ ios: { ...ios, latest: '0.11.0' }, android }, { ios, android }, none), { ios, android });
});

test('a store that could not be read keeps what was published', () => {
  assert.deepEqual(nextFile({ ios, android }, { ios }, none), { ios, android });
  assert.deepEqual(nextFile(null, { ios }, none), { ios });
});

test('a version never goes back', () => {
  assert.equal(nextFile({ ios }, { ios: { ...ios, latest: '0.9.4' } }, none).ios.latest, '0.12.0');
});

test('the minimum comes from the repo, and goes when it is taken out', () => {
  const held = nextFile(null, { ios }, { ...none, ios: '0.10.0' });
  assert.equal(held.ios.minimum, '0.10.0');
  assert.deepEqual(nextFile(held, { ios }, none), { ios });
  assert.throws(() => nextFile(null, { ios }, { ...none, ios: '0.10' }), /not a version/);
});
