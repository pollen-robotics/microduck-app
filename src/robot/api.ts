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
  /** The address the advertisement carries, or `null` from a robot with no
   *  network. Every robot this app supports broadcasts the field. */
  ipv4: string | null;
};

/** What the session says about the link underneath every screen. */
export type LinkState = 'down' | 'connecting' | 'up';

export const scan = () => invoke<Advertised[]>('scan');
export const selectRobot = (address: string) => invoke<void>('select_robot', { address });
export const linkMtu = () => invoke<number | null>('link_mtu');

/** Mirrors `duck_ipc_proto::SystemInfoResult`. */
export type SystemInfo = {
  name: string;
  /** The SoC serial — the durable handle, surviving both a rename and a change
   *  of Bluetooth address. `null` where there is none to read. */
  serial: string | null;
  uptime_seconds: number;
};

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
export type UnitState = 'active' | 'restarting' | 'failed' | 'inactive';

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
  /** `null` when no health probe is configured.
   *
   * **`false` must not be shown to anybody on its own**, and the daemon says
   * so: four different verdicts answer it, and one of them is `degraded` —
   * which the health gate deliberately *commits* a release onto. Read it with
   * `degraded` and `reason`. */
  healthy: boolean | null;
  /** The fault belongs to the board rather than to the installed release.
   *
   * Sent because it was needed and missing: `robotctl update status` printed
   * UNHEALTHY for a bench board with its servo supply off, which made a
   * release that had rolled back for an unrelated reason look as though it
   * were the cause. This screen had the same bug for the same reason.
   *
   * Only meaningful when `healthy` is `false`. Absent from a robot below API
   * v33, which reads as the strict verdict it meant. */
  degraded?: boolean;
  /** The verdict in words: the reason `robotd` gave, or what went wrong in the
   *  asking. Absent for a healthy robot and for a component with no probe.
   *
   *  Also where the two verdicts the booleans cannot tell apart go — a
   *  `robotd` that did not answer at all, and one that answered in a shape
   *  `updaterd` cannot parse, which is a robot that is very likely fine. Both
   *  fail the gate; only this string says which happened. */
  reason?: string | null;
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

/** Mirrors `commands::Greeting`. Shown, not weighed: the session refuses a
 *  robot below the floor before any screen can ask, so anything that answers
 *  is one this app supports. */
export type Greeting = {
  api_version: number;
  daemon_version: string | null;
  revision: string | null;
};

/** Mirrors `duck_ipc_proto::Outcome`. */
export type Outcome = 'success' | { rolled_back: { reason: string } } | { aborted: { reason: string } };

/** Mirrors `duck_ipc_proto::LogEntry`. */
export type LogEntry = {
  /** Unix seconds. */
  at: number;
  component: string;
  from: string | null;
  to: string | null;
  outcome: Outcome;
  run: number | null;
};

/** Mirrors `duck_ipc_proto::RunTranscript`. */
export type RunTranscript = {
  run: number;
  component: string;
  events: unknown[];
  available: number[];
};

export const robotGreeting = () => invoke<Greeting | null>('robot_greeting');
export const updateSelect = (version: string) => invoke<unknown>('update_select', { version });
export const updateLog = (limit: number) => invoke<LogEntry[]>('update_log', { limit });
export const updateShow = (run?: number) => invoke<RunTranscript>('update_show', { run: run ?? null });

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
 *  address is a cache that dies when the adapter's address moves. */
export type Remembered = {
  serial: string | null;
  address: string;
  name: string;
};

export const rememberedRobot = () => invoke<Remembered | null>('remembered_robot');

/** Mirrors `commands::Resume`. `absent` means the remembered robot did not
 *  answer the radio — it is off, out of range, or its address has moved — and
 *  carries the sweep that established it, so the picker needs no scan of its
 *  own. The robot stays remembered either way. */
export type Resume = { state: 'opened' } | { state: 'absent'; seen: Advertised[] };

export const resumeRobot = () => invoke<Resume>('resume_robot');
export const forgetRobot = () => invoke<void>('forget_robot');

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

/** Start the policy driving, or stop it — the *second* half of what the pad's
 *  Start button does. Always a toggle: the robot owns the state and names the
 *  one it ended in, because a belief held here drifts the moment anything else
 *  moves the robot. */
export const robotEnable = () => invoke<Intent>('robot_enable');

/** Stop the policy driving. **Not a toggle** — it only ever stops.
 *
 * The toggle above is the pad's Start and is right for a control that means
 * "the other one". A stop is not that: somebody watching a one-shot do
 * something alarming wants it to stop, and a toggle pressed a moment after the
 * policy finished would set the robot driving again. The robot goes back to its
 * home pose, so this ends a skill mid-run rather than waiting out its length. */
export const stopDriving = () => invoke<Intent>('stop_driving');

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
};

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

/** The id `robot.rebootMotors`'s answer comes back under — `teleop.rs`'s
 *  `REBOOT_MOTORS_ID`, mirrored here rather than derived because the answer
 *  has to be recognised by *id*: an `Intent` is two optional fields, and
 *  nothing about the shape of `{"accepted": true}` tells it apart from the
 *  next call's answer the way `media.video`'s `rotate` does. A test in
 *  `teleop.rs` pins the number so the two cannot drift. */
export const REBOOT_MOTORS_ID = 3;

/** **Reboot the servos** — the way back from a joint in latched hardware error
 *  without taking the battery out.
 *
 * An overload, an overheat or an electrical shock latches inside the servo and
 * holds its torque off until it is power-cycled; nothing else this app can
 * send clears it, and until it is cleared `robot.init` stands the robot up
 * with a dead joint in it.
 *
 * **Only on this transport, and that is the point rather than an accident.**
 * `btd` refuses it over BLE beside `robot.relax` — a servo bus cycled while
 * the robot is standing is a button whose failure mode is the floor. `mediad`
 * permits it because a peer holding this session has the camera, so whoever
 * presses it is looking at the robot. A screen offering it without the video
 * would be asking for the refusal back.
 *
 * **The robot ends up limp.** Torque goes off on every joint first, and it is
 * still off when the servos come back, so it has to be stood up again
 * afterwards. Whoever presses it should be holding the robot or have it lying
 * down. */
export const rebootMotorsLine = () => invoke<string>('teleop_reboot_motors');

export const headLine = (
  neck_pitch: number,
  head_pitch: number,
  head_yaw: number,
  head_roll: number,
) => invoke<string>('teleop_head', { neckPitch: neck_pitch, headPitch: head_pitch, headYaw: head_yaw, headRoll: head_roll });
