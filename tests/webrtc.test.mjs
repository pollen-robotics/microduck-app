import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Compile the real transport and replace only the native IPC boundary.
const source = readFileSync(new URL('../src/robot/webrtc.ts', import.meta.url), 'utf8')
  .replace("import { invoke } from '@tauri-apps/api/core';", 'const invoke = (...args) => globalThis.nativeInvoke(...args);');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { Session } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

class Socket {
  static instances = [];
  constructor() { Socket.instances.push(this); this.closed = false; }
  close() { this.closed = true; this.onclose?.(); }
  send() {}
}
class Peer {
  static instances = [];
  constructor() { Peer.instances.push(this); this.closed = false; }
  close() { this.closed = true; }
}
globalThis.WebSocket = Socket;
globalThis.RTCPeerConnection = Peer;
const tick = () => new Promise(resolve => setImmediate(resolve));

async function connected() {
  globalThis.nativeInvoke = async () => ({ port: 1234, token: 'local-token' });
  const phases = [];
  const session = new Session('192.0.2.1', { onPhase: p => phases.push(p), onStream() {}, onLine() {} });
  session.connect();
  await tick();
  const ws = Socket.instances.at(-1);
  ws.onmessage({ data: JSON.stringify({ type: 'sessionStarted', sessionId: 'test' }) });
  await tick();
  const pc = Peer.instances.at(-1);
  const channel = { readyState: 'open', close() { this.closed = true; }, send() {} };
  pc.ondatachannel({ channel });
  pc.connectionState = 'connected';
  pc.onconnectionstatechange();
  assert.equal(phases.at(-1), 'connected');
  return { session, ws, pc, channel, phases };
}

test('losing the authenticated signalling socket closes the control channel', async () => {
  const { session, ws, pc, channel, phases } = await connected();
  ws.onclose();
  assert.equal(pc.closed, true);
  assert.equal(channel.closed, true);
  assert.equal(session.open, false);
  assert.equal(phases.at(-1), 'closed');
});

test('a disconnected peer cannot silently resume an old control session', async () => {
  const { session, pc, channel, phases } = await connected();
  const callback = pc.onconnectionstatechange;
  pc.connectionState = 'disconnected';
  callback();
  assert.equal(channel.closed, true);
  pc.connectionState = 'connected';
  callback();
  assert.equal(session.open, false);
  assert.equal(phases.at(-1), 'closed');
});

test('closing while the native tunnel opens never creates a late WebSocket', async () => {
  let resolve;
  globalThis.nativeInvoke = () => new Promise(r => { resolve = r; });
  const before = Socket.instances.length;
  const session = new Session('192.0.2.1', { onPhase() {}, onStream() {}, onLine() {} });
  session.connect();
  session.close();
  resolve({ port: 1234, token: 'local-token' });
  await tick();
  assert.equal(Socket.instances.length, before);
});
