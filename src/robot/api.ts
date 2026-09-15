/**
 * The Rust side, as the webview sees it.
 *
 * Every function here is one `invoke`, and every one returns a typed value or
 * throws a sentence. There is deliberately no JSON-RPC in this file and none
 * anywhere above it: `mobile-app.md` §3 puts the protocol in Rust so the app
 * cannot drift from the daemon, and a screen that started unwrapping envelopes
 * would be the first step back.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** A robot as its advertisement describes it — no connection involved. */
export type Advertised = {
  address: string;
  name: string;
  rssi: number | null;
  /** The advertisement named our service. The strongest evidence available
   *  before connecting; "serves our characteristic" is the authoritative test
   *  and needs a link. */
  serves_us: boolean;
  bonded: boolean;
  /** From the advertisement. `null` on a release from before it carried one;
   *  `0.0.0.0` means a robot with no network, which is a different state. */
  ipv4: string | null;
};

/** What the session says about the link underneath every screen. */
export type LinkState = 'down' | 'connecting' | 'up';

export const scan = () => invoke<Advertised[]>('scan');
export const selectRobot = (address: string) => invoke<void>('select_robot', { address });
export const linkMtu = () => invoke<number | null>('link_mtu');

export const systemInfo = () => invoke<unknown>('system_info');
export const robotHealth = () => invoke<unknown>('robot_health');

/** Mirrors `duck_ipc_proto::NetState`. */
export type NetState = 'connected' | 'connecting' | 'disconnected' | 'unavailable';

/** Mirrors `duck_ipc_proto::Security`. */
export type Security = 'open' | 'wep' | 'wpa_psk' | 'wpa3_sae' | 'enterprise';

/** Mirrors `duck_ipc_proto::NetStatusResult`. Everything past `state` is absent
 *  when not connected. */
export type NetStatus = {
  state: NetState;
  ssid: string | null;
  /** 0-100, NetworkManager's own scale rather than dBm. */
  signal: number | null;
  ip4: string | null;
  ip6: string | null;
  mac: string | null;
  iface: string | null;
};

/** Mirrors `duck_ipc_proto::Network`. */
export type Network = {
  ssid: string;
  signal: number;
  security: Security;
  /** A stored profile already exists, so offer "connect" rather than asking for
   *  a password the robot does not need. */
  saved: boolean;
};

export const netStatus = () => invoke<NetStatus>('net_status');
export const netScan = () => invoke<{ networks: Network[] }>('net_scan');
export const netConnect = (ssid: string, passphrase: string) =>
  invoke<unknown>('net_connect', { ssid, passphrase });
export const netForget = (ssid: string) => invoke<unknown>('net_forget', { ssid });

/** Link state changes, so a screen can say "reconnecting" rather than freeze. */
export const onLinkState = (fn: (state: LinkState) => void) =>
  listen<LinkState>('link', (e) => fn(e.payload));

/**
 * Id-less lines from the robot — subscription notifications, `update.progress`
 * being the one that will matter. Not replies, and never mistaken for one:
 * correlation is by JSON-RPC id on the Rust side.
 */
export const onNotification = (fn: (value: unknown) => void) =>
  listen<unknown>('robot-notification', (e) => fn(e.payload));

// ── updates ──────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::Phase`. */
export type Phase =
  | 'idle' | 'preflight' | 'checking' | 'downloading' | 'verifying' | 'extracting'
  | 'running_pre_hook' | 'swapping' | 'running_post_hook' | 'applying'
  | 'health_gate' | 'committing' | 'rolling_back';

/** Mirrors `duck_ipc_proto::Progress`, the payload of a progress notification. */
export type Progress = {
  component: string;
  phase: Phase;
  /** 0-100 for downloads, `null` for phases with nothing to measure. */
  percent: number | null;
  detail: string | null;
};

/** Mirrors `duck_ipc_proto::ComponentStatus`. */
export type ComponentStatus = {
  component: string;
  installed: string | null;
  phase: Phase;
  /** `null` when no health probe is configured. */
  healthy: boolean | null;
  pinned: string | null;
};

/** Mirrors `duck_ipc_proto::CheckResult`, which is a tagged union on `state`. */
export type CheckResult =
  | { state: 'up_to_date'; installed: string }
  | { state: 'available'; installed: string | null; candidate: string; mandatory: boolean; changelog: string | null }
  | { state: 'incompatible'; candidate: string; reason: string }
  | { state: string; [k: string]: unknown };

/** Mirrors `duck_ipc_proto::InstalledRelease`. */
export type InstalledRelease = {
  version: string;
  active: boolean;
  golden: boolean;
  source_revision: string | null;
};

export const updateStatus = () => invoke<ComponentStatus[]>('update_status');
export const updateCheck = () => invoke<CheckResult>('update_check');
export const updateApply = () => invoke<unknown>('update_apply');
export const updateWatch = () => invoke<void>('update_watch');
export const updateUnwatch = () => invoke<void>('update_unwatch');
export const updateInstalled = () => invoke<InstalledRelease[]>('update_installed');
export const updateRollback = () => invoke<unknown>('update_rollback');

/** An `update.progress` notification, picked out of the id-less stream. */
export const onProgress = (fn: (p: Progress) => void) =>
  onNotification((value) => {
    const line = value as { method?: string; params?: Progress };
    if (line?.method === 'update.progress' && line.params) fn(line.params);
  });
