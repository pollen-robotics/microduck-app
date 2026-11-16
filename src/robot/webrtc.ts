/**
 * The other transport: video and a datachannel, over the robot's own wifi.
 *
 * `mobile-app.md` §1.2 anticipated this — the app owns the robot over BLE and
 * opens a WebRTC session when there is a network to open one on. The two are
 * not rivals: BLE is what works when there is no network, which is the case the
 * whole radio path exists for, and this is where video and driving belong. A
 * 20-byte notification budget is not a control transport.
 *
 * **This file is the exception to "the protocol lives in Rust", and only
 * halfway.** A peer connection and a `<video>` element are the webview's by
 * nature. But the lines that go down the datachannel are built in
 * `src-tauri/src/teleop.rs` from the daemon's own types, so what is here is
 * signalling and plumbing — there is deliberately not a single JSON-RPC method
 * name in it.
 *
 * The protocol below is `mediad`'s, read off its own console
 * (`mediad/webclient/index.html`) rather than guessed at. Getting the `peer`
 * message shapes wrong is the one mistake that produces silence rather than an
 * error.
 */

import { invoke } from '@tauri-apps/api/core';

/** `mediad`'s signalling port for legacy development sessions. */
const SIGNALLING_PORT = 8443;

/** What a caller needs to know, in words rather than as a state machine. */
export type Phase =
  | 'idle'
  | 'signalling'
  | 'negotiating'
  | 'connected'
  | 'failed'
  | 'closed';

export type Events = {
  onPhase: (phase: Phase, detail?: string) => void;
  /** The robot's video, ready to attach to a `<video>`. */
  onStream: (stream: MediaStream) => void;
  /** **Every** line the robot sends down the control channel, answers
   *  included. Not just the id-less ones: `media.video` is asked as a call
   *  because its push is best-effort, and its answer is a `result` under an
   *  id — dropping those left the mount rotation unknown and the picture
   *  sideways whenever the push lost its race with the channel opening. */
  onLine: (value: unknown) => void;
};

/**
 * One session with one robot.
 *
 * Deliberately not a React hook: a peer connection outliving a re-render is the
 * normal case, and tying its lifetime to one is how you get two.
 */
export class Session {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private control: RTCDataChannel | null = null;
  private sessionId: string | null = null;
  private closed = false;

  constructor(
    private readonly host: string,
    private readonly events: Events,
  ) {}

  get open(): boolean {
    return this.control?.readyState === 'open';
  }

  /** Send a line the Rust side built. Dropped if the channel is not open —
   *  which for a continuous intent is right: the next one is 100 ms away, and
   *  `robotd`'s deadman stops the robot if none arrive. */
  send(line: string): void {
    if (this.control?.readyState === 'open') this.control.send(line);
  }

  connect(): void {
    this.closed = false;
    this.events.onPhase('signalling');
    void this.connectAsync();
  }

  private async connectAsync(): Promise<void> {
    let url: string;
    try {
      const local = await invoke<{ port: number; token: string } | null>('open_secure_media', { host: this.host });
      url = local
        ? `ws://127.0.0.1:${local.port}/${local.token}`
        : `ws://${this.host}:${SIGNALLING_PORT}`;
    } catch (e) {
      // The Rust side reached and authenticated the robot before answering, so a failure here is
      // already the specific sentence — no permission, wrong network, no gateway, wrong code.
      if (!this.closed) this.end('failed', String(e));
      return;
    }
    if (this.closed) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      // A sentence, a blank line, then what was thrown — `say.ts`'s shape,
      // spelled out because this file is compiled alone by its test.
      this.end('failed', `Could not start the video. Try again.\n\n${String(e)}`);
      return;
    }
    this.ws = ws;

    ws.onerror = () => {
      // **The failure worth naming**, because on a phone it has a cause the
      // message would not suggest: iOS will not let an app touch a local
      // address until the user has allowed it, and a refusal looks exactly
      // like a robot that is not there.
      this.end(
        'failed',
        `No answer from ${this.host}. If this is the first time, iOS may be asking ` +
          `for permission to reach devices on your network — allow it and try ` +
          `again. Otherwise the robot may not be on this network, or mediad ` +
          `may not be running.`,
      );
    };
    ws.onclose = () => {
      if (!this.closed) this.end('closed');
    };
    ws.onmessage = (event) => {
      void this.onSignalling(String(event.data)).catch(() => {
        if (!this.closed) this.end('failed', 'The robot sent invalid media signalling.');
      });
    };
  }

  close(): void {
    this.end('idle');
  }

  private end(phase: Phase, detail?: string): void {
    this.closed = true;
    if (this.ws) this.ws.onclose = this.ws.onerror = this.ws.onmessage = null;
    if (this.pc) this.pc.onconnectionstatechange = this.pc.ondatachannel = this.pc.ontrack = this.pc.onicecandidate = null;
    if (this.control) this.control.onclose = this.control.onerror = this.control.onopen = this.control.onmessage = null;
    this.control?.close();
    this.pc?.close();
    this.ws?.close();
    this.control = null;
    this.pc = null;
    this.ws = null;
    this.sessionId = null;
    this.events.onPhase(phase, detail);
  }

  private post(message: Record<string, unknown>): void {
    this.ws?.send(JSON.stringify(message));
  }

  private async onSignalling(raw: string): Promise<void> {
    if (this.closed) return;
    const msg = JSON.parse(raw) as Record<string, any>;

    switch (msg.type) {
      case 'welcome':
        // The server names us, then we ask who is producing. `list` takes no
        // fields.
        this.post({ type: 'list' });
        break;

      case 'list': {
        const producers: any[] = msg.producers ?? [];
        if (producers.length === 0) {
          this.events.onPhase(
            'failed',
            'The robot is reachable but is not producing video. `mediad` ' +
              'registers as a producer when its pipeline starts, so its ' +
              'journal is where this goes next.',
          );
          return;
        }
        // On a LAN there is exactly one producer and it is this robot. A
        // session already under way means this listing is a robot appearing,
        // not an invitation — two consumers on one robot is refused anyway.
        if (this.sessionId) break;
        this.events.onPhase('negotiating');
        this.post({ type: 'startSession', peerId: producers[0].id });
        break;
      }

      case 'sessionStarted':
        this.sessionId = msg.sessionId;
        this.newPeerConnection();
        break;

      case 'peer':
        // **The robot offers and we answer**, which is the direction the
        // sender wants: it knows what it is sending. `sdp` and `ice` ride
        // flattened alongside `sessionId`.
        if (!this.pc) break;
        if (msg.sdp) {
          await this.pc.setRemoteDescription(msg.sdp);
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.post({
            type: 'peer',
            sessionId: this.sessionId,
            sdp: { type: 'answer', sdp: answer.sdp },
          });
        } else if (msg.ice) {
          await this.pc.addIceCandidate({
            candidate: msg.ice.candidate,
            sdpMLineIndex: msg.ice.sdpMLineIndex,
          });
        }
        break;

      case 'endSession':
      case 'error':
        this.end('failed', msg.details ?? 'the robot ended the session');
        break;

      default:
        break;
    }
  }

  private newPeerConnection(): void {
    // No ICE servers: this is a LAN, both ends can see each other, and a STUN
    // round trip would only add a pause. Reaching a robot from outside its
    // network is a different path with a relay in it.
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    pc.ontrack = (event) => {
      if (event.streams[0]) this.events.onStream(event.streams[0]);
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.post({
          type: 'peer',
          sessionId: this.sessionId,
          ice: {
            candidate: event.candidate.candidate,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      }
    };

    // **Connected means both halves: the media and the datachannel.** The
    // peer connection reports `connected` a moment before the robot's channel
    // opens, and `send` drops a line on a channel that is not open — so a
    // screen that sent its one-off questions on `connected` (the state
    // subscription, the camera mount) lost them, and waited for state forever
    // over a live picture.
    let mediaUp = false;
    let channelUp = false;
    const ready = () => {
      if (!this.closed && mediaUp && channelUp) this.events.onPhase('connected');
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        mediaUp = true;
        ready();
      }
      if (pc.connectionState === 'failed') {
        this.end('failed', 'the media connection could not be established');
      }
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
        this.end('closed');
      }
    };

    // **The robot creates the datachannel, so we receive it.** `mediad` opens
    // one per consumer rather than waiting for the peer, so a client that opens
    // nothing still gets a control surface — and one that opened its own would
    // get a second, unrouted channel.
    pc.ondatachannel = (event) => {
      this.control = event.channel;
      this.control.onclose = () => this.end('closed');
      this.control.onerror = () => this.end('failed', 'The control channel failed.');
      if (this.control.readyState === 'open') channelUp = true;
      this.control.onopen = () => {
        channelUp = true;
        ready();
      };
      ready();
      this.control.onmessage = (e) => {
        try {
          const line = JSON.parse(String(e.data));
          // Handed over whole, id or not. There is no pending-call table on
          // this side — the two questions this app asks are sent once and
          // their answers read by shape — and an answer filtered out here is
          // an answer nothing can recover: `media.video` is a call, and
          // `mediad` replies to it under the id it was asked with.
          if (line) this.events.onLine(line);
        } catch {
          // A line this client cannot read is the robot's business, not a
          // reason to tear the session down.
        }
      };
    };
  }
}
