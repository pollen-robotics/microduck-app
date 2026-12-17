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
import { withDetail } from './say';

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
  /** The address the advertisement carries, or `null` from a robot with no
   *  network. Every robot this app supports broadcasts the field. */
  ipv4: string | null;
  /** This computer is connected to it right now. */
  connected: boolean;
};

/** What the session says about the link underneath every screen. */
export type LinkState = 'down' | 'connecting' | 'up';

/** Point the session at a robot, with the PIN to open it. Connects on the
 *  next call, which fails with `PIN_NEEDED` or `PIN_WRONG` if the PIN is
 *  missing or refused. */
export const selectRobot = (address: string, pin: string | null) =>
  invoke<void>('select_robot', { address, pin });

/** A robot's setup code, `md1:<first name>:<64 hex>`, optionally after its
 *  18-digit label serial and a `:` — the whole line is what the QR printed on
 *  the robot carries, and what its ID EEPROM holds. Mirrors
 *  `session::SecureCredential::parse`. */
const SETUP_CODE = /^(?:\d{18}:)?(md1:([A-Za-z0-9._-]{1,128}):[0-9a-fA-F]{64})$/;
export const isSetupCode = (text: string) => SETUP_CODE.test(text);
/** The `md1:…` part of a scanned or pasted line, without the label serial, or
 *  `null` for anything that is not a setup code. */
export const setupCodeOf = (text: string) => SETUP_CODE.exec(text)?.[1] ?? null;
/** The robot a setup code is for: its first name, `duck-xxxx`, which is also
 *  what it advertises until somebody renames it. */
export const setupCodeRobot = (code: string) => SETUP_CODE.exec(code)?.[2] ?? null;


/** This build can read a setup-code QR with the camera: phones only. */
export const canScan = () => invoke<boolean>('can_scan');

/** Mirrors `session::PIN_NEEDED` and `session::PIN_WRONG`, which is how a
 *  screen knows to ask for the code rather than show an error.
 *  `tests/access-words.test.mjs` fails if these and the Rust ones drift. */
export const PIN_NEEDED = 'This duck needs its code.';
export const PIN_WRONG = 'That code does not match this duck.';
export const isPinError = (e: unknown) => {
  const text = String(e);
  // The refusal goes on to say how many tries are left.
  return text === PIN_NEEDED ||
    text.startsWith(PIN_WRONG) ||
    text.includes('secure authentication') ||
    text.includes('secure BLE authentication') ||
    text.includes('confirm the key') ||
    text.includes('Bluetooth pairing failed:') ||
    text.includes('Timeout during execution of write');
};
export const accessError = (e: unknown) => {
  const text = String(e);
  if (text.includes('Timeout during execution of write')) {
    return withDetail(
      'Bluetooth pairing timed out. On Android, pair this duck in Settings → Connected devices → Pair new device, then return and tap Connect.',
      text,
    );
  }
  // Every way the secure handshake fails — no answer, a key not confirmed, a
  // frame that would not decode — asks the same thing of the person holding
  // the phone, so it is said once, with the step that failed as the detail.
  if (
    text.includes('secure') ||
    text.includes('authentication frame') ||
    text.includes('confirm the key') ||
    text.includes('Bluetooth pairing failed:')
  ) {
    return withDetail(
      'Could not check this duck’s QR code. Scan it again with the phone close to the duck.',
      text,
    );
  }
  return text;
};
export const linkMtu = () => invoke<number | null>('link_mtu');

/** Mirrors `duck_ipc_proto::SystemInfoResult`. */
export type SystemInfo = {
  name: string;
  /** The SoC serial — the durable handle, surviving both a rename and a change
   *  of Bluetooth address. `null` where there is none to read. */
  serial: string | null;
  uptime_seconds: number;
  /** What its owner says it looks like. Absent: never said, or before v78. */
  looks?: Looks | null;
};

/** Mirrors `duck_ipc_proto::Looks`: plain words, which may be newer than this
 *  app's own lists (`colours.ts`, `looks.ts`). */
export type Looks = { colour: string; pattern: string };

/** Mirrors `duck_ipc_proto::Battery`. Absent means *not read yet*, which is not
 *  the same as empty and must never be drawn as an empty battery. */
export type Battery = { volts: number; percent: number };

/** Mirrors `duck_ipc_proto::MotorThermal`. */
export type MotorThermal = { hottest: string; max_c: number; mean_c: number };

/** Mirrors `duck_ipc_proto::HealthResult`. */
export type Health = {
  healthy: boolean;
  /** Only meaningful when `healthy` is false: the fault is a property of the
   *  board rather than of the running release, so rolling back cannot fix it. */
  degraded?: boolean;
  reason?: string | null;
  battery?: Battery | null;
  motors?: MotorThermal | null;
  /** Board temperature in °C — the hottest of the SoC's thermal zones.
   *
   * **Distinct from `motors`, and the pair is the point.** `duck_ipc_proto`
   * spells out why they are two fields: a robot that has been walking has hot
   * *servos*, while a board in a warm enclosure with a blocked vent has a hot
   * *SoC* and cool motors. They fail differently, they are fixed differently,
   * and one number cannot stand for both — which is what a screen showing only
   * the servos was making it do.
   *
   * Absent off Linux, and on a kernel without thermal sysfs. */
  cpu_temp_c?: number | null;
  /** **What the heat is costing**, which the temperature alone does not say.
   *  Absent from a robot below API v33, and on a kernel with no `cpufreq`. */
  cpu_throttle?: CpuThrottle | null;
  /** The control loop's own account of itself. Absent until it has run. */
  control_loop?: LoopHealth | null;
  /** The servo bus. Always there. */
  bus?: BusHealth;
  /** The IMU board on the servo bus. Absent from a robot too old to say. */
  imu?: ImuHealth | null;
};

/** Mirrors `duck_ipc_proto::LoopHealth`. `achieved_hz` is `null` for the
 *  first second: not measured yet, which is not 0 Hz. */
export type LoopHealth = {
  target_hz: number;
  achieved_hz: number | null;
  ticks: number;
  missed: number;
  last_tick_age_ms: number;
};

/** Mirrors `duck_ipc_proto::BusHealth`. `missing` lists servo ids, and is
 *  **left out when empty** — every servo answering is the usual case. */
export type BusHealth = {
  consecutive_errors: number;
  startup_failures: number;
  missing?: number[];
};

/** Mirrors `duck_ipc_proto::ImuHealth`. */
export type ImuHealth = {
  ready: boolean;
  stale_blocks: number;
  consecutive_stale_blocks: number;
  /** Left out when false. */
  missing?: boolean;
};

/** Mirrors `duck_ipc_proto::CpuThrottle` — how hard the board is being clocked
 *  down, and what it is being clocked down to.
 *
 * **Two readings of one thing, because either alone is half an answer**, and
 * the daemon's own reasoning is worth keeping beside the code that renders it.
 * The level is the thermal governor's own action, so it says *heat* is the
 * cause — but it is an index into a frequency table, and "6 of 6" tells nobody
 * what the robot lost. The ceiling is what it lost, in the units the board is
 * specified in, but a low ceiling can also be a userspace policy rather than
 * heat. Together they say both, and disagreeing — a level of 0 under a lowered
 * ceiling — is itself the useful reading. */
export type CpuThrottle = {
  /** The cpufreq cooling device's current state: 0 is unthrottled. */
  level: number;
  /** The deepest state that device has, so `level` means something without the
   *  reader knowing the board. Zero when no cooling device was found. */
  max_level: number;
  /** What the CPU may currently clock to, in kHz — `scaling_max_freq`, what it
   *  is *allowed* to do rather than what it happens to be doing. */
  khz: number;
  /** What it could clock to cold, in kHz — `cpuinfo_max_freq`. */
  max_khz: number;
};

/** Is anything holding the clock down?
 *
 * Either reading counts, and this mirrors `CpuThrottle::throttled` rather than
 * deciding for itself: the governor having wound the level up is the ordinary
 * case, and a ceiling below the hardware maximum with the level still at zero
 * is the other one — somebody pinned it from userspace, which is worth seeing
 * rather than hiding, because the thermal governor was not the one who did
 * it. */
export function throttled(t: CpuThrottle): boolean {
  return t.level > 0 || (t.max_khz > 0 && t.khz < t.max_khz);
}

/** Mirrors `duck_ipc_proto::UnitState`. */
export type UnitState = 'active' | 'restarting' | 'failed' | 'inactive' | 'absent' | 'unknown';

/** Mirrors `duck_ipc_proto::ServiceUnit`. */
export type ServiceUnit = {
  unit: string;
  state: UnitState;
  /** What the running process published about itself, or `null` when it
   *  published nothing — stopped, or a build too old to publish. */
  identity: { service: string; version: string; revision?: string | null } | null;
};

export const systemInfo = () => invoke<SystemInfo>('system_info');
export const robotHealth = () => invoke<Health>('robot_health');
export const systemServices = () => invoke<ServiceUnit[]>('system_services');

/** `name` as *stored*, which may be a trimmed version of what was sent — show
 *  this rather than the input. */
export const setName = (name: string) => invoke<{ name: string }>('set_name', { name });

/** The API version from which a robot keeps its own looks. */
export const LOOKS_SINCE = 78;
export const setLooks = (colour: string, pattern: string) =>
  invoke<Looks>('set_looks', { colour, pattern });

/** Mirrors `duck_ipc_proto::VolumeResult`. */
export type Volume = {
  /** Percent, 0–100; 0 is muted. */
  volume: number;
  /** False on a board without the mixer the level is written to: the level is
   *  kept, and changes nothing anybody can hear. */
  applies: boolean;
};

/** The speaker level. Rejects on a robot older than API v66. */
export const robotVolume = () => invoke<Volume>('robot_volume');

/** Set it — heard at once, and kept. Resolves to the level as stored. */
export const setVolume = (volume: number) => invoke<Volume>('set_volume', { volume });

export type Telemetry = {
  /** The owner's choice, as stored. */
  enabled: boolean;
  /** Whether anything is actually sent: false when the robot's environment
   *  forces it off whatever the choice. */
  active: boolean;
};

/** Whether the duck shares anonymous usage data. Rejects before API v47. */
export const telemetryStatus = () => invoke<Telemetry>('telemetry_status');

/** Turn it on or off, at once and for good. Off deletes the robot's id. */
export const setTelemetry = (enabled: boolean) => invoke<Telemetry>('set_telemetry', { enabled });

/** Restarts the robot. The link goes with it; the session reconnects when it
 *  comes back, the same as through an update. */
export const systemReboot = () => invoke<unknown>('system_reboot');

// ── account ──────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::AccountLoginResult`. */
export type AccountLogin = {
  /** The short code somebody types. Lead with this. */
  user_code: string;
  verification_uri: string;
  /** RFC 8628's "page that needs no code typed into it" — **Hugging Face does
   *  not send one**, so today this equals `verification_uri`. Treat it as
   *  somewhere to send them, never as "the code is handled". */
  verification_uri_complete: string;
  /** Seconds the code is good for; in a status reply, what is left. */
  expires_in: number;
  interval: number;
};

/** Mirrors `duck_ipc_proto::AccountStatusResult`. Three independent facts. */
export type AccountStatus = {
  account: { username: string; expires_in?: number } | null;
  login: AccountLogin | null;
  last_error: string | null;
};

export const accountStatus = () => invoke<AccountStatus>('account_status');
export const accountLogin = (force: boolean) => invoke<unknown>('account_login', { force });
export const accountLogout = () => invoke<unknown>('account_logout');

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
  /** The `net.connect` in flight, from the moment the robot accepts it until
   *  it answers; absent otherwise, and on robots older than API v57. */
  joining?: Joining | null;
};

/** Mirrors `duck_ipc_proto::JoinStep`: the stages of a join, in the order a
 *  successful one passes through them. `key_rejected` is almost always a wrong
 *  password, seen seconds before `net.connect` answers `bad_key`. */
export type JoinStep = 'scanning' | 'associating' | 'authenticating' | 'key_rejected' | 'addressing';

/** Mirrors `duck_ipc_proto::Joining`. `timeout_seconds` is an upper bound for
 *  a progress bar, not an estimate. */
export type Joining = {
  ssid: string;
  step: JoinStep;
  elapsed_seconds: number;
  timeout_seconds: number;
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
/** Android 17's local network permission, asked for **before** a media session exists. Asked
 *  inside the session instead, the system dialog hid the page, the screen's visibility handler
 *  closed the session it was opening, and the first Drive came up with no video. Resolves at once
 *  where the permission does not exist or is already granted; rejects with what to do if denied. */
export const ensureLocalNetwork = () => invoke<void>('ensure_local_network');
export const netScan = () => invoke<{ networks: Network[] }>('net_scan');
export const netConnect = (ssid: string, passphrase: string) =>
  invoke<unknown>('net_connect', { ssid, passphrase });
export const netForget = (ssid: string) => invoke<unknown>('net_forget', { ssid });

/** Link state changes, so a screen can say "reconnecting" rather than freeze. */
export const onLinkState = (fn: (state: LinkState) => void) =>
  listen<LinkState>('link', (e) => fn(e.payload));

/**
 * Id-less lines from the robot — subscription notifications. Not replies, and
 * never mistaken for one: correlation is by JSON-RPC id on the Rust side.
 */
export const onNotification = (fn: (value: unknown) => void) =>
  listen<unknown>('robot-notification', (e) => fn(e.payload));

// ── photos ───────────────────────────────────────────────────────────────────

/**
 * A photo the duck took (`photo.list`, answered by `nfcd`). `name` is the
 * duck's local time it was taken, `2026-11-11_14-03-27`, and is what the photo
 * is asked for and kept under. `taken_s` is seconds since the epoch.
 */
export type Photo = { name: string; bytes: number; taken_s: number };
export type PhotoProgress = { name: string; done: number; total: number };

export const photoList = () => invoke<{ photos: Photo[] }>('photo_list');
/** The API version `photo.take` arrived in: below it, no button. */
export const PHOTO_TAKE_SINCE = 68;
/** The duck poses, counts down with its light and shoots. Answered when it
 *  starts; the photo lands in `photo.list` a few seconds later. */
export const photoTake = () =>
  invoke<{ accepted: boolean; reason?: string | null }>('photo_take');
/** A photo, or its small preview, as a `data:` URL — from what this phone
 *  kept if it has it, over Bluetooth otherwise. A whole photo is tens of
 *  chunks over the radio; {@link onPhotoProgress} says how far it got. */
export const photoFetch = (photo: Photo, preview: boolean) =>
  invoke<string>('photo_fetch', { name: photo.name, preview, bytes: photo.bytes });
export const photoDelete = (name: string) =>
  invoke<{ deleted: boolean }>('photo_delete', { name });
/** Whether the phone saves and shares natively — Android, whose WebView has
 *  neither `navigator.share` nor a long-press "save image". */
export const photoNative = () => invoke<boolean>('photo_native');
/** Into the phone's gallery, Pictures/MicroDuck (Android). */
export const photoSave = (photo: Photo) =>
  invoke<void>('photo_save', { name: photo.name, bytes: photo.bytes });
/** The system share sheet, on the photo file (Android). */
export const photoShare = (photo: Photo) =>
  invoke<void>('photo_share', { name: photo.name, bytes: photo.bytes });
export const onPhotoProgress = (fn: (p: PhotoProgress) => void) =>
  listen<PhotoProgress>('photo-progress', (e) => fn(e.payload));

// ── NFC cards ────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::NfcWriteResult`. `written: false` is a refusal the
 *  duck explains in `reason` — no card in time, a card it cannot write. */
export type NfcWriteResult = { written: boolean; uid?: string; reason?: string };
/** Mirrors `duck_ipc_proto::NfcRecord`. */
export type NfcRecord = { type: 'text' | 'uri'; value: string };
/** Mirrors `duck_ipc_proto::NfcReadResult`. `read` is true for a blank card too. */
export type NfcReadResult = {
  read: boolean;
  uid?: string;
  records?: NfcRecord[];
  reason?: string;
};

/** Write `text` onto the next card touched to the duck's head. Waits for it. */
export const nfcWrite = (text: string, timeoutS: number) =>
  invoke<NfcWriteResult>('nfc_write', { text, timeoutS });
/** What the next card touched to the duck's head holds. Waits for it. */
export const nfcRead = (timeoutS: number) => invoke<NfcReadResult>('nfc_read', { timeoutS });
/** Cards touched to the head read but acted on by nothing, for `ttlS` (or
 *  ended, `on` false). False: a robot too old to hold them (before v75). */
export const nfcHold = (on: boolean, ttlS?: number) => invoke<boolean>('nfc_hold', { on, ttlS });

// ── the OS ───────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::OsAvailable`: the channel's newest build. */
export type OsAvailable = {
  version: string;
  /** The 14-digit build time, which is what identifies it. */
  build: string;
  /** Bytes to download. */
  size: number;
};

/** Mirrors `duck_ipc_proto::OsSlot`: the slot that is not booted. */
export type OsSlot = {
  slot: string | null;
  /** `null` when the slot was flashed, or has never been written. */
  build: string | null;
  /** Whether RAUC last saw it boot healthy. Only a good slot can be switched to. */
  good: boolean;
  installed: string | null;
};

/** Mirrors `duck_ipc_proto::OsBuild`: one published build. */
export type OsBuild = {
  channel: string;
  build: string;
  version: string;
};

/** `OsStatus::phase`, a string on the wire: the image's script names these. */
export type OsPhase = 'idle' | 'checking' | 'downloading' | 'installing' | 'rebooting';

/** Mirrors `duck_ipc_proto::OsStatus`, the answer to every `os.*` call.
 *  `null` is always "not known", never zero. */
export type OsStatus = {
  machine: string | null;
  channel: string | null;
  /** `A` or `B`. */
  slot: string | null;
  /** `null` on a slot written by flashing a card rather than by an update. */
  installed_build: string | null;
  available: OsAvailable | null;
  other: OsSlot | null;
  /** Oldest first. */
  builds: OsBuild[];
  phase: OsPhase | string;
  /** Percent downloaded, while `phase` is `downloading`. */
  progress: number;
  message: string | null;
  /** How the last update ended, written on the boot after it. */
  last_result: string | null;
  /** Whether the duck installs Pollen's updates by itself. **Absent on an
   *  image without the switch (1.4.2 and older), which means "no switch", not
   *  off**: such a duck only ever updates when asked. */
  auto_updates?: boolean | null;
  /** The early ring of Pollen's rollouts the duck joined. Absent like `auto_updates`. */
  ring?: OsRing | null;
};

/** `duck_ipc_proto::OsRing`. */
export type OsRing = 'none' | 'beta-tester' | 'alpha-tester';

/** Whether this duck's image installs Pollen's updates by itself, and so has
 *  the switch. */
export const hasAutoUpdates = (s: OsStatus): boolean => typeof s.auto_updates === 'boolean';

export const osStatus = () => invoke<OsStatus>('os_status');
export const osCheck = () => invoke<OsStatus>('os_check');
/** The channel's newest, or the named build — older ones included. */
export const osApply = (build?: string) => invoke<OsStatus>('os_apply', { build: build ?? null });
export const osSwitch = () => invoke<OsStatus>('os_switch');
/** The owner's switch. A field left out keeps its value. Only for a duck
 *  [`hasAutoUpdates`] says has it: an older one refuses the call. */
export const osSet = (p: { autoUpdates?: boolean; ring?: OsRing }) =>
  invoke<OsStatus>('os_set', { autoUpdates: p.autoUpdates ?? null, ring: p.ring ?? null });

/** A gamepad the robot is bonded to — `proto::Pad`. */
export type Pad = {
  mac: string;
  /** Empty when BlueZ has no name for it yet. */
  name: string;
  paired: boolean;
  /** Reconnects on its own after a reboot. Paired but untrusted does not. */
  trusted: boolean;
  connected: boolean;
  /** How full its battery is, when the duck knows (a Nintendo pad, read by
   *  `padd`). Absent means unknown — never "empty". The pad's own five levels;
   *  it reports nothing finer. (API v65) */
  battery?: PadBattery;
};

export type PadBatteryLevel = 'full' | 'medium' | 'low' | 'critical' | 'empty';
export type PadBattery = { level: PadBatteryLevel; charging: boolean };

/** Worth telling someone before the pad dies mid-drive. */
export const padBatteryLow = (b: PadBattery) =>
  b.level === 'low' || b.level === 'critical' || b.level === 'empty';

/** "battery full", "battery low, charging". */
export const padBatteryWords = (b: PadBattery) =>
  `battery ${b.level}${b.charging ? ', charging' : ''}`;

/** `driver` is `padd`, the service that drives from a pad. */
export type PadStatus = { pads: Pad[]; driver: UnitState };

export type PadPairFailure =
  | 'not_found'
  | 'ambiguous'
  | 'timeout'
  | 'no_adapter'
  | 'rejected'
  | 'other';

export type PadPairResult =
  | { outcome: 'paired'; pad: Pad }
  | {
      outcome: 'failed';
      reason: PadPairFailure;
      detail?: string | null;
      /** For `ambiguous`, the pads that were in pairing mode — pair one by
       *  its `mac`. Absent from a robot older than API v51. */
      candidates?: Pad[];
    };

export const padStatus = () => invoke<PadStatus>('pad_status');
/** Takes whichever pad is in pairing mode; the robot looks for 30 s. */
export const padPair = (mac?: string) => invoke<PadPairResult>('pad_pair', { mac: mac ?? null });
export const padForget = (mac: string) => invoke<{ removed: boolean }>('pad_forget', { mac });

/** Mirrors `commands::Greeting`. Shown, not weighed: the session refuses a
 *  robot below the floor before any screen can ask, so anything that answers
 *  is one this app supports. */
export type Greeting = {
  api_version: number;
  daemon_version: string | null;
  revision: string | null;
};

export const robotGreeting = () => invoke<Greeting | null>('robot_greeting');

// ── logs ─────────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::LogsResult`. */
export type Logs = {
  /** The unit as systemd names it, so asking for `robotd` shows what was read. */
  unit: string;
  /** Oldest first, the way a journal reads. A line wrapped in `-- … --` is the
   *  robot's own insertion, not journald's — it marks where a daemon restarted,
   *  which a tail spanning an update otherwise cannot show. */
  lines: string[];
  /** Lines were dropped from the front to fit. Not an error: it is what asking
   *  for more than the radio can carry looks like. */
  truncated: boolean;
};

/** The robot clamps this too; it is here so the UI does not offer more. */
export const MAX_LOG_LINES = 500;

export const systemLogs = (unit: string, lines: number, boot: number) =>
  invoke<Logs>('system_logs', { unit, lines, boot });

// ── which robot this phone opens on ──────────────────────────────────────────

/** Mirrors `crate::remembered::Remembered`. The serial is the identity; the
 *  address and the IPv4 are caches, checked against it before being trusted. */
export type Remembered = {
  serial: string | null;
  address: string;
  name: string;
  ipv4: string | null;
  /** Unix seconds. */
  last_used: number;
  /** The PIN it last accepted. */
  pin?: string | null;
};

/** Mirrors `crate::remembered::Sighting`: a known robot, and whether this
 *  sweep heard it. `in_use`: heard, but something else is connected to it, so
 *  `seen` is `null`. */
export type Sighting = { robot: Remembered; seen: Advertised | null; in_use: boolean };

/** Mirrors `crate::remembered::Nearby`. `new` is every robot heard that
 *  matches no known one, those without a network first. */
export type Nearby = { known: Sighting[]; new: Advertised[] };

export const knownRobots = () => invoke<Remembered[]>('known_robots');
export const lookAround = () => invoke<Nearby>('look_around');
/** Point the session at a known robot heard at `address`, insisting on its
 *  serial: the first call refuses any other robot answering there. */
/** Open a known robot with its remembered PIN, or with `pin` when the
 *  remembered one is missing or was refused. */
export const openKnown = (address: string, serial: string | null, pin?: string) =>
  invoke<void>('open_known', { address, serial, pin: pin ?? null });
export const forgetRobot = (robot: Remembered) =>
  invoke<void>('forget_robot', { serial: robot.serial, address: robot.address });
/** Close the link to the robot the session holds, still knowing it. */
export const letGo = () => invoke<void>('let_go');
/** Make it quack, so it can be told from the others. */
export const robotChirp = () => invoke<unknown>('robot_chirp');

/** The duck's voice bank, by kind of sound — `duck_ipc_proto::SoundTag`. The
 *  robot picks a random variant each time, so two quacks differ. */
export type SoundTag = 'chirp' | 'greet' | 'alarm' | 'coo' | 'inquire';
export const robotSound = (tag: SoundTag) => invoke<unknown>('robot_sound', { tag });

/** What a sing or light tap over Bluetooth came to. `over_ble: false` is a
 *  robot whose `btd` does not route it yet: not a failure, the same call works
 *  over the video connection. */
export type OverBle = { over_ble: boolean; accepted: boolean; reason: string | null };
/** Switch a game, sing or the light over Bluetooth. `over_ble: false` from a
 *  `btd` too old to route it: send the same over the video connection. */
export const robotPlay = (mode: PlayMode, on: boolean) => invoke<OverBle>('robot_play', { mode, on });

/** `robot.mode`: which of the robot's switches are on. `laser`, `theremin`
 *  and `flashlight` come with v67 and are absent while off. */
export type ModeNow = {
  mode: string;
  soccer?: { active: boolean; autonomous?: boolean };
  autonomous?: boolean;
  laser?: boolean;
  theremin?: boolean;
  flashlight?: boolean;
};
/** `null` from a `btd` that does not route `robot.mode` over Bluetooth. */
export const robotMode = () => invoke<ModeNow | null>('robot_mode');
/** The API version whose `btd` switches the play modes and the light over
 *  Bluetooth, and says which is on (`robot.mode`): v67, daemon 0.23. Before
 *  it they go over the video connection only. */
export const PLAY_OVER_BLE_SINCE = 67;

// ── gaits ────────────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::PolicySlot`. */
export type PolicySlot = {
  /** `"walk"`, `"stand"`, … */
  slot: string;
  /** The file running in it. Absent means the slot is empty — a capability this
   *  robot does not have, rather than a fault. */
  path: string | null;
  /** `"official"`, `"community"` or `"local"`. A string rather than an enum so
   *  a client older than an origin reports it verbatim instead of failing. */
  origin: string | null;
  /** Config overrides this slot, rather than it resolving to the mode default. */
  overridden: boolean;
  /** Why the slot is not running what was asked of it — an override that failed
   *  to load, with `path` naming what is actually running instead. */
  error: string | null;
};

/** Mirrors `duck_ipc_proto::PoliciesResult`. */
export type Policies = {
  mode: string;
  enabled: boolean;
  slots: PolicySlot[];
  /** Has the robot reached its home pose? `robot.do` is refused while this is
   *  false, and **that refusal expires on its own** — unlike every other reason
   *  it says no, which stay true until somebody acts. `null` from a robot too
   *  old to say (added API v30). */
  homed?: boolean | null;
  /** Is the duck parked in its seat? **"Stand up" is two different calls and
   *  this is how a client tells which**: a duck on its feet comes up with
   *  `robot.init`, a duck in its seat is held by the `sit_toggle` latch, which
   *  `init` argues with rather than winning (API v31). */
  sitting?: boolean | null;
  /** Why the last change that named no slot failed — a reload or a whole-robot
   *  reset. **A skill added or removed lands here**: `robot.setSkill` accepts
   *  and then triggers a reload, so without reading this a client says a skill
   *  was added and the person finds out it was not by pressing the button. */
  change_error?: string | null;
};

/** Mirrors `duck_ipc_proto::PolicySearchHit`. */
export type PolicyHit = {
  id: string;
  origin: string;
  likes: number | null;
  downloads: number | null;
};

/** Mirrors `duck_ipc_proto::PolicyCheckResult`, for the official set. */
export type PolicyCheck = {
  repo: string | null;
  installed: string | null;
  available: string | null;
  versions: string[];
  unreachable: string | null;
};

/** Mirrors `duck_ipc_proto::PolicyInstallResult`. **`reloaded` is the half a
 *  client is tempted to drop**: false means the set is on disk and the robot is
 *  still running the one before it, a restart away — which is exactly the case
 *  where a screen that only says "done" is lying. */
export type Installed = {
  installed: string;
  /** Absent on a first install. */
  previous: string | null;
  reloaded: boolean;
};

/** Mirrors `duck_ipc_proto::PolicyFetchResult`. Downloaded, not yet running.
 *
 * **The manifest fields are what decide where it goes**, and `docs/policy-
 * manifest.md` states the rule: `kind` says who ends the policy, and
 * `command.encoding` says what the daemon feeds it. A constant-command
 * `episodic` policy is a *skill* — added to the table, asked for by name. A
 * `perpetual` one is a gait and belongs in a slot. A `phase` or `posture_flag`
 * one is neither: the daemon drives it, and it belongs in the one slot built
 * for it. Everything below rides on the fetch a client already makes, so
 * nothing has to be asked of the person tapping. */
export type Fetched = {
  path: string;
  repo: string;
  revision: string;
  commit: string | null;
  file: string;
  origin: string;
  name: string | null;
  description: string | null;
  /** `episodic`, `perpetual` or `scripted` — who supplies the ending. */
  kind?: string | null;
  /** Seconds it runs. Absent for a perpetual policy, which has no length of
   *  its own: a caller wanting it as a one-shot has to choose one. */
  duration_s?: number | null;
  action_scale?: number | null;
  /** Seconds a perpetual policy needs to get back to its idle command. */
  unwind_s?: number | null;
  /** The twist that means "stop" — what a skill unwinds to. */
  idle?: [number, number, number] | null;
  /** Absent or `constant` for the skill family, `phase` for a ground pick,
   *  `posture_flag` for a sit↔stand. */
  encoding?: string | null;
  chain?: boolean;
  schema_version?: number | null;
};

/** Mirrors `duck_ipc_proto::SkillParams`. The same shape read and written, so
 *  a client can list, change one field and send it back. */
export type Skill = {
  name: string;
  path?: string | null;
  /** Seconds it runs. Required for a name this robot does not already have. */
  duration?: number | null;
  /** The twist fed to the network while it runs. Absent is all zeros, which is
   *  what most one-shots want. */
  command?: [number, number, number] | null;
  /** The twist driven on the way back, from the manifest's `command.idle`. */
  unwind?: [number, number, number] | null;
  unwind_s?: number | null;
  chain?: boolean | null;
  action_scale?: number | null;
  gain_ratio?: number | null;
  /** Read-only: config has an opinion about this one, rather than it being one
   *  the release ships. **This is what says whether it may be removed** — the
   *  daemon refuses to take a built-in out of the table. */
  overridden?: boolean;
};

/** Mirrors `duck_ipc_proto::SkillsResult`. **Both lists matter**: `built_in`
 *  names `robot.do` answers to that the daemon drives itself, so they are not
 *  in the editable table and cannot be edited — but a robot can do them. */
export type Skills = { skills: Skill[]; built_in: string[] };

/** Mirrors `duck_ipc_proto::IntentResult`. `accepted: false` with a reason is
 *  an answer — a robot whose control loop is not running says so. */
export type Intent = { accepted: boolean; reason?: string | null };

export const robotSkills = () => invoke<Skills>('robot_skills');

/** **The robot moves when this succeeds.** */
export const robotDo = (skill: string) => invoke<Intent>('robot_do', { skill });

/** Power the joints and stand up. The call everything else waits on. */
export const robotInit = () => invoke<unknown>('robot_init');

/** **Reboot the servos** — the way back from one that has tripped.
 *
 * A servo that has latched an overload, an overheat or an electrical shock
 * holds its own torque off until it is power-cycled. Nothing else this app can
 * send clears it, so a duck with one tripped joint stands up on the others,
 * `robot.health` names the joint in its reason, and [`robotInit`] does nothing
 * but fail the same way. Until `btd` routed this, the way out was ssh or the
 * battery.
 *
 * **Torque comes off every joint before the bus is cycled**, so a robot that is
 * standing will drop — which is the one thing the screen offering this has to
 * say before it asks. `accepted` means the intent was taken, *not* that the
 * servos are back: the robot is limp afterwards and [`robotInit`] stands it up.
 *
 * A robot whose `btd` predates the route refuses it by name — "not available
 * over Bluetooth" — rather than failing obscurely. */
export const rebootMotors = () => invoke<Intent>('robot_reboot_motors');

/** **Put the duck to sleep** (`robot.rest`, v39): it sits, eases into its rest
 *  pose, then goes limp, torque off. Accepted is the sequence started, not
 *  done: `robot.policies` says when it is. */
export const robotRest = () => invoke<Intent>('robot_rest');

/** **Switch the drive mode** (`robot.setMode`): walking, or on its rollers.
 *  It walks home, swaps policies and drives again. Ask about the rollers
 *  first. Refused over Bluetooth by a `btd` that does not route it. */
export const robotSetMode = (mode: 'walk' | 'roller') => invoke<Intent>('robot_set_mode', { mode });

/** Start the policy driving, or stop it — the *second* half of what the pad's
 *  Start button does. Always a toggle: the robot owns the state and names the
 *  one it ended in, because a belief held here drifts the moment anything else
 *  moves the robot. */
export const robotEnable = () => invoke<Intent>('robot_enable');

/** Start the policy driving. **Not a toggle** — it only ever starts.
 *
 * **How a fallen duck stands back up.** [`robotInit`] ramps the joints home but
 * leaves a duck on its side lying there, still `fallen`; the enable is what
 * hands it to the standing policy, which gets it up — the pad's second Start. */
export const startDriving = () => invoke<Intent>('start_driving');

/** Stop the policy driving. **Not a toggle** — it only ever stops.
 *
 * The toggle above is the pad's Start and is right for a control that means
 * "the other one". A stop is not that: somebody watching a one-shot do
 * something alarming wants it to stop, and a toggle pressed a moment after the
 * policy finished would set the robot driving again. The robot goes back to its
 * home pose, so this ends a skill mid-run rather than waiting out its length. */
export const stopDriving = () => invoke<Intent>('stop_driving');

/** Android's status and navigation bars hidden (`on`) or shown: the app's
 *  full screen. Does nothing on other platforms. */
export const setImmersive = (on: boolean) => invoke<void>('immersive', { on });
/** The drive page held in landscape (Android), or the screen following the phone again. */
export const setLandscape = (on: boolean) => invoke<void>('landscape', { on });

export const robotPolicies = () => invoke<Policies>('robot_policies');
export const policyCheck = () => invoke<PolicyCheck>('policy_check');
export const policyInstall = (version?: string) =>
  invoke<Installed>('policy_install', { version: version ?? null });
export const policySearch = (query: string) =>
  invoke<{ models: PolicyHit[] }>('policy_search', { query });
/** Download one onto the robot, without running it.
 *
 * `file` is normally left out: "the only `.onnx` in the repo" is what every
 * single-policy repo has, and the daemon resolves it. It is needed for a repo
 * that publishes a *set* — several files under one manifest — where the daemon
 * refuses rather than guessing, and names the ones it found. */
export const policyFetch = (repo: string, revision?: string, file?: string) =>
  invoke<Fetched>('policy_fetch', {
    repo,
    revision: revision ?? null,
    file: file ?? null,
  });

/** **Persists** — this is what the robot boots into, not a try-until-reboot.
 *
 * Two things the reply carries that a caller must not throw away. A refusal is
 * `accepted: false` and a sentence in a *successful* call, not an error. And an
 * acceptance is a swap **queued**: the control loop republishes the slots when
 * it has done it, so `robotPolicies()` sent straight afterwards honestly
 * reports the old file. */
export const loadPolicy = (slot: string, path: string) =>
  invoke<Intent>('load_policy', { slot, path });
export const resetSlot = (slot: string) => invoke<Intent>('reset_slot', { slot });
export const resetAllPolicies = () => invoke<Intent>('reset_all_policies');

/** Add a downloaded policy to the table `robot.do` answers to, or change one.
 *
 * **Adding, not replacing.** A one-shot put in a slot evicts the gait that was
 * there; put here it is simply another thing the robot can be asked to do. */
export const setSkill = (skill: Skill) => invoke<Intent>('set_skill', { skill });

/** Take one back out. Only ever one config added — `overridden` says which. */
export const removeSkill = (name: string) => invoke<Intent>('remove_skill', { name });

// ── teleop lines, built in Rust ──────────────────────────────────────────────
//
// These return a JSON-RPC *line* rather than sending anything: the datachannel
// belongs to the webview, and the protocol belongs to the daemon. `teleop.rs`
// builds them from `duck-ipc-proto`, so a field renamed there fails the Rust
// build instead of silently steering wrong.
//
// They are notifications — no id, no reply — which is how continuous intents
// travel. At 50 Hz a reply per message would be pure overhead.

/** Forward m/s, left m/s, turning-left rad/s, in the robot's trunk frame. */
export const moveLine = (vx: number, vy: number, vyaw: number) =>
  invoke<string>('teleop_move', { vx, vy, vyaw });

/** The beak, 0 shut to 1 wide, as a line for the datachannel. */
export const mouthLine = (open: number) => invoke<string>('teleop_mouth', { open });

/** The twist a finger lifting off a control has to produce.
 *
 *  **Not an emergency stop**, and nothing should imply it is: the real backstop
 *  is `robotd`'s deadman, which zeroes the twist when intents stop arriving —
 *  so a dropped link stops the robot whether or not this was sent. */
export const stopLine = () => invoke<string>('teleop_stop');

/** Ask the robot to stream its state. A call, not an intent — the lines that
 *  follow carry no id, which is what makes them notifications. */
export const subscribeLine = (hz: number) => invoke<string>('teleop_subscribe', { hz });

/** The part of `duck_ipc_proto::RobotState` the drive screen renders. A subset
 *  on purpose: the full state carries every joint angle, and a phone watching a
 *  video wants to know whether the robot fell over, not fifteen numbers. */
export type RobotState = {
  move: { requested: [number, number, number]; applied: [number, number, number]; limited_by?: string[] };
  safety: { fallen: boolean; limp: boolean };
  loop: { hz: number; missed: number };
  policy: string;
  /** Each present only while that mode is on, so absent is off — or a robot
   *  too old to have the mode, which reads the same to a chip. */
  theremin?: { note_hz?: number | null } | null;
  laser?: { camera: string } | null;
  soccer?: { autonomous: boolean; phase: string } | null;
  autonomous?: boolean;
};

/** A play mode the video connection switches — `teleop.rs`'s `PlayMode`. */
export type PlayMode = 'laser' | 'soccer' | 'soccer_auto' | 'autonomous' | 'theremin' | 'flashlight';
/** The id each mode's answer comes back under: `teleop.rs`'s `MODE_ID_BASE`. */
export const MODE_ID_BASE = 10;
export const MODE_ORDER: PlayMode[] = ['laser', 'soccer', 'soccer_auto', 'autonomous', 'theremin', 'flashlight'];
/** Switch a mode, as a line for the datachannel. The light flips whatever `on` says. */
export const modeLine = (mode: PlayMode, on: boolean) => invoke<string>('teleop_mode', { mode, on });

/** Ask what the video is — and **how far the camera is mounted from upright**.
 *
 * `mediad` stopped rotating pixels (a pipeline `videoflip` cost the board 22
 * fps), so the stream is the picture the camera took: sideways, on a robot
 * whose camera is a quarter turn off. Whoever shows it turns it, which is a
 * CSS transform and free. The page cannot work the angle out — a 180° mount
 * looks exactly like an upright one — so it asks.
 *
 * `mediad` pushes the same thing as a notification when the channel opens, but
 * its own comment calls that best-effort: it can be sent before the peer's
 * channel is open and then dropped. So this is asked as well as listened for. */
export const videoLine = () => invoke<string>('teleop_video');

/** What `media.video` answers, either way it arrives. */
export type VideoInfo = {
  width: number;
  height: number;
  /** Degrees clockwise the camera is mounted from upright. */
  rotate: number;
};

export const headLine = (
  neck_pitch: number,
  head_pitch: number,
  head_yaw: number,
  head_roll: number,
) => invoke<string>('teleop_head', { neckPitch: neck_pitch, headPitch: head_pitch, headYaw: head_yaw, headRoll: head_roll });

// ── the vet book ────────────────────────────────────────────────────────────

/** Mirrors `duck_ipc_proto::vetbook::Wear`: what one servo has been through. */
export type Wear = {
  torqued_s: number;
  /** Total angle turned, either way, radians: the joint's odometer. */
  travel_rad: number;
  /** Current over time, ampere-seconds: how hard it has worked. */
  charge_as: number;
  hottest_c: number;
  /** Time at or above 60 °C. */
  hot_s: number;
  /** Latched hardware alerts, each one a torque-off until a reboot. */
  trips: { overheat: number; encoder: number; shock: number; overload: number };
};

/** Mirrors `vetbook::MotorRecord`: one joint's servo, and the ones before it. */
export type MotorRecord = {
  id: number;
  joint: string;
  /** When the servo now in it went in, Unix seconds. */
  installed: number;
  wear: Wear;
  identity: { model: number; firmware: number } | null;
  retired: { installed: number; removed: number; wear: Wear }[];
};

/** Mirrors `vetbook::VetEvent`: something worth a date. */
export type VetEvent = {
  at: number;
  /** `opened`, `update`, `swap`, `note`, `charge`, `policy`. */
  kind: string;
  text: string;
};

/** Mirrors `duck_ipc_proto::vetbook::Vetbook`, the answer to `robot.vetbook`
 *  (API v42). Every field defaults on the robot's side, so a missing one is
 *  zero, not an error. Only what the page reads is typed here. */
export type Vetbook = {
  schema: number;
  /** When the book was started, Unix seconds — as good as the clock was. */
  opened: number;
  life: {
    powered_s: number;
    /** Time with torque on: on its feet, or posing. */
    torqued_s: number;
    walking_s: number;
    standing_s: number;
    sitting_s: number;
    in_hands_s: number;
    /** Time lying on the floor after a fall. */
    fallen_s: number;
    theremin_s: number;
    singing_s: number;
    distance_m: number;
    turned_rad: number;
    boots: number;
    /** Daemon starts, a crash's restart included. */
    starts: number;
    updates: number;
    falls: number;
    soft_landings: number;
    pickups: number;
    ground_picks: number;
    sit_downs: number;
    stand_ups: number;
    wake_ups: number;
    pets: number;
    songs: number;
    motor_reboots: number;
    power_offs: number;
    charges: number;
    skills: Record<string, number>;
    bus_drops: number;
    missed_ticks: number;
    hottest_motor_c: number;
    hottest_cpu_c: number;
    lowest_volts: number;
    highest_volts: number;
    tallies: Record<string, number>;
    highs: Record<string, number>;
    lows: Record<string, number>;
  };
  motors: MotorRecord[];
  /** Oldest first. */
  events: VetEvent[];
  /** The software version it last booted, e.g. `0.24.2`. */
  last_version: string;
};

/** `duck_ipc_proto::vetbook::FIRST_BOOK`, 2026-10-01 UTC: no vet book is older
 *  than the vet book itself. */
export const VET_FIRST_BOOK = 1_790_812_800;

/** When the book was really opened (`Vetbook::opened_at`). The board has no
 *  RTC: a `robotd` that opened its book before NTP set the clock wrote
 *  systemd's build date, months early — "200 days" on a new duck. A date
 *  before {@link VET_FIRST_BOOK} is that; the first real date in the book
 *  stands in for it, or nothing if there is none yet. */
export function vetOpenedAt(book: Vetbook): number | null {
  if (book.opened >= VET_FIRST_BOOK) return book.opened;
  const dates = [
    ...book.events.map((e) => e.at),
    ...book.motors.flatMap((m) => [m.installed, ...(m.retired ?? []).flatMap((r) => [r.installed, r.removed])]),
  ].filter((at) => at >= VET_FIRST_BOOK);
  return dates.length ? Math.min(...dates) : null;
}

/** `duck_ipc_proto::vetbook::HOT_C`: a servo at or above this is running hot. */
export const VET_HOT_C = 60;

/** Since API v42; an older `robotd` answers METHOD_NOT_FOUND. */
export const VETBOOK_SINCE = 42;
export const robotVetbook = () => invoke<Vetbook>('robot_vetbook');
export const robotVetbookNote = (text: string) => invoke<unknown>('robot_vetbook_note', { text });

/** Mirrors `duck_ipc_proto::VetbookShareResult`: where the shared book went. */
export type VetbookShareResult = {
  /** The card's page, with buttons to post it; it unfurls as the card. */
  url: string;
  /** The card alone, as a PNG. */
  image: string;
  /** `<user>/<robot name>-vetbook`. */
  dataset: string;
  /** Which card the share drew: `notebook`, `purikura`, `fifa`… */
  card: string;
  /** In the gallery after this share. Always false from an `updaterd` before v45. */
  listed: boolean;
  /** Sent, but Hugging Face had not said it was saved when the duck stopped
   *  waiting; it lands a minute or so later. Absent from an older `updaterd`,
   *  which called that a network error (see {@link vetShareMayHaveLanded}). */
  pending?: boolean;
};

/** Whether a failed share may have gone through after all. An `updaterd`
 *  from before `pending` gave up on a slow Hub after 30 s and reported
 *  "uploading the vet book: error sending request", while the Hub saved the
 *  book anyway (49 s, seen). A refusal — "Hugging Face answered 401" — or a
 *  failure before the upload is a real failure. */
export function vetShareMayHaveLanded(error: string): boolean {
  return error.includes('uploading the vet book') && !error.includes('Hugging Face answered');
}
/** `vetbook.share` since v43; `listed` since v45 (ignored before: never listed). */
export const VETBOOK_SHARE_SINCE = 43;
export const VETBOOK_LISTED_SINCE = 45;
/** The vet book Space, whose front page is the gallery of listed ducks —
 *  DuckStagram (`updater/src/vetbook.rs`'s `SPACE_URL`). */
export const DUCKSTAGRAM_URL = 'https://pollen-robotics-microduck-vetbook.hf.space';
/** Publish the vet book to the duck's Hugging Face account, `listed` in
 *  DuckStagram or not. Needs the duck signed in; a few seconds of network. */
export const vetbookShare = (listed: boolean) => invoke<VetbookShareResult>('vetbook_share', { listed });
