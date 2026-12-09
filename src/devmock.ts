/**
 * **A pretend duck, for working on the screens in a browser.** Dev builds
 * only, and only with `?mock` in the URL (`?mock=awake` to start awake): every
 * `invoke` is answered here instead of by the Rust side, so the home screen can
 * be seen asleep and awake without a robot, Bluetooth or Tauri. `&update=ready`
 * offers a new version; `&update=downloading` is one on its way in;
 * `&update=hawkbit` is a 1.5.0 duck with the auto-update switch and the fleet's
 * update installed, waiting for a restart; `&update=staged` is a 1.4.2 duck
 * with the new version in the other slot, from an install whose reboot never
 * came.
 * `&health=degraded` and `&health=bad` are a duck that is not well. There is no
 * video — the eye shows its frame and "No video". `&reach=held` (or
 * `not-seen`, `stale-bond`, `code`, `too-old`, `bluetooth`) is a duck this
 * phone cannot reach, for that reason: the link starts down, and Get help
 * says why (`robot/reach.ts`).
 */

import { mockIPC } from '@tauri-apps/api/mocks';

const params = new URLSearchParams(location.search);
/** `?mock` alone is the duck asleep: an empty value must still count. */
export const MOCK = import.meta.env.DEV && params.has('mock') ? params.get('mock') || 'asleep' : null;
/** `&page=settings` and the like: the page the pretend duck opens on. */
export const MOCK_PAGE = MOCK !== null ? params.get('page') : null;
const MOCK_UPDATE = MOCK !== null ? params.get('update') : null;
const MOCK_HEALTH = MOCK !== null ? params.get('health') : null;
/** `&reach=held` and the like: why the pretend duck cannot be reached. */
export const MOCK_REACH = MOCK !== null ? params.get('reach') : null;

/** What a real session says for each, as `robot/reach.ts` reads it. */
const LINK_LOST =
  'Lost the Bluetooth connection to the duck. Keep the phone close to it, check it is switched on, and try again.\n\n';
const UNREACHABLE: Record<string, string> = {
  held: `${LINK_LOST}Connection timed out`,
  'stale-bond': `${LINK_LOST}Failed to encrypt the connection, the connection has timed out unexpectedly.`,
  code: 'That code does not match this duck. 2 more tries before it hangs up.',
  'too-old':
    'This robot speaks API v40, and this app needs v49 (robot 0.18.5) or newer. Update it with `duckctl os apply` and try again.',
};

export function installMock() {
  let enabled = MOCK === 'awake';
  let upAt = 0;
  let sitting = false;
  let autonomous = false;
  let flashlight = false;
  const yes = { accepted: true, reason: null };
  const AVAILABLE = { version: '0.7.0', build: '20261118090000', size: 184_000_000 };
  let installed = '20261101120000';
  let update: { phase: string; progress: number } =
    MOCK_UPDATE === 'downloading' ? { phase: 'downloading', progress: 42 } : { phase: 'idle', progress: 0 };

  const day = 86_400;
  const born = Math.floor(Date.now() / 1000) - 74 * day;
  const wear = (turns: number, hottest: number, overload = 0) => ({
    torqued_s: 180_000,
    travel_rad: turns * 2 * Math.PI,
    charge_as: 9_000,
    hottest_c: hottest,
    hot_s: 0,
    trips: { overheat: 0, encoder: 0, shock: 0, overload },
  });
  const JOINTS = [
    'left_hip_yaw', 'left_hip_roll', 'left_hip_pitch', 'left_knee', 'left_ankle',
    'neck_pitch', 'head_pitch', 'head_yaw', 'head_roll',
    'right_hip_yaw', 'right_hip_roll', 'right_hip_pitch', 'right_knee', 'right_ankle', 'beak',
  ];
  const vetbook = {
    schema: 1,
    opened: born,
    life: {
      powered_s: 412_000, walking_s: 61_000, standing_s: 90_000, sitting_s: 120_000, in_hands_s: 8_000,
      distance_m: 3_420, turned_rad: 9_000, boots: 96, updates: 7, falls: 41, soft_landings: 33,
      pickups: 212, wake_ups: 180, pets: 389, songs: 4, charges: 52, motor_reboots: 3,
      skills: { kick: 64, bow: 12 }, hottest_motor_c: 66, hottest_cpu_c: 71,
      tallies: {}, lows: {},
      highs: { top_speed_mps: 0.34, walk_streak_m: 212, tilt_survived_deg: 38, spin_dps: 410, on_one_charge_s: 9_400 },
    },
    motors: JOINTS.map((joint, i) => ({
      id: 10 + i,
      joint,
      installed: joint === 'left_knee' ? born + 40 * day : born,
      wear: wear(800 + ((i * 337) % 2400), 44 + ((i * 7) % 20), joint === 'right_knee' ? 3 : 0),
      identity: { model: 1200, firmware: 52 },
      retired: joint === 'left_knee' ? [{ installed: born, removed: born + 40 * day, wear: wear(2900, 69, 5) }] : [],
    })),
    events: [
      { at: born, kind: 'opened', text: 'the vet book was opened' },
      { at: born + 12 * day, kind: 'update', text: 'updated to 0.5.2' },
      { at: born + 40 * day, kind: 'swap', text: 'new servo in left_knee' },
      { at: born + 41 * day, kind: 'note', text: 'reglued the beak' },
      { at: born + 60 * day, kind: 'update', text: 'updated to 0.6.0' },
      { at: born + 70 * day, kind: 'charge', text: 'charged' },
    ],
  };

  /** `os.status`, moved on a step each time it is read while an update runs. */
  function osNow() {
    if (update.phase === 'downloading') {
      update.progress = Math.min(100, update.progress + 12);
      if (update.progress >= 100) update = { phase: 'installing', progress: 100 };
    } else if (update.phase === 'installing') {
      update = { phase: 'rebooting', progress: 100 };
    } else if (update.phase === 'rebooting') {
      update = { phase: 'idle', progress: 0 };
      installed = AVAILABLE.build;
    }
    /** The new version already in slot B, healthy, until the duck boots it. */
    const staged =
      (MOCK_UPDATE === 'hawkbit' || MOCK_UPDATE === 'staged') && installed !== AVAILABLE.build
        ? { slot: 'B', build: AVAILABLE.build, good: true, installed: null }
        : null;
    return {
      machine: 'microduck',
      channel: 'stable',
      slot: 'A',
      installed_build: installed,
      available: MOCK_UPDATE ? AVAILABLE : null,
      other: staged,
      builds: [],
      phase: update.phase,
      progress: update.progress,
      message: null,
      last_result: null,
      // `?update=hawkbit`: a 1.5.0 duck, with the switch. Any other value is a
      // 1.4.2 duck: no such fields.
      ...(MOCK_UPDATE === 'hawkbit' && {
        auto_updates: autoUpdates,
        ring,
      }),
    };
  }

  let autoUpdates = true;
  let ring = 'none';

  let telemetry = true;

  mockIPC((cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    switch (cmd) {
      case 'known_robots':
        return [{ name: 'Ducky-Duck', address: 'mock', serial: null }];
      case 'look_around': {
        if (MOCK_REACH === 'bluetooth') throw 'Bluetooth is off. Turn it on to find your robot.';
        const robot = { name: 'Ducky-Duck', address: 'mock', serial: null };
        const seen = {
          address: 'mock', name: 'Ducky-Duck', rssi: -71, serves_us: true, bonded: true, ipv4: null, connected: false,
        };
        return { known: [{ robot, seen: MOCK_REACH === 'not-seen' ? null : seen }], new: [] };
      }
      case 'open_known':
        return null;
      case 'robot_health':
        if (MOCK_HEALTH === 'degraded')
          return {
            healthy: false,
            degraded: true,
            reason: 'servo power is off',
            battery: { volts: 7.6, percent: 72 },
          };
        if (MOCK_HEALTH === 'bad')
          return {
            healthy: false,
            reason: 'control loop stalled',
            battery: { volts: 7.6, percent: 72 },
          };
        return { healthy: true, battery: { volts: 7.6, percent: 72 } };
      case 'robot_policies':
        // Getting up takes a while on a real duck: awake only 3 s after asked.
        return { mode: 'walk', enabled: enabled && Date.now() >= upAt, slots: [], homed: true, sitting };
      case 'net_status':
        return { state: 'connected', ssid: 'home', signal: 80, ip4: '127.0.0.1', ip6: null, mac: null, iface: 'wlan0' };
      case 'system_info':
        if (MOCK_REACH && UNREACHABLE[MOCK_REACH]) throw UNREACHABLE[MOCK_REACH];
        return { name: 'Ducky-Duck', serial: null, uptime_seconds: 3600 };
      case 'account_status':
        return { account: null };
      case 'robot_volume':
        return { volume: 70, applies: true };
      case 'telemetry_status':
        return { enabled: telemetry, active: telemetry };
      case 'set_telemetry':
        telemetry = Boolean(a.enabled);
        return { enabled: telemetry, active: telemetry };
      case 'os_apply':
        // A pretend install: downloading, then installing, then on the new build.
        update = { phase: 'downloading', progress: 0 };
        return osNow();
      case 'os_status':
      case 'os_check':
        return osNow();
      case 'os_switch':
        if (MOCK_UPDATE === 'hawkbit' || MOCK_UPDATE === 'staged') update = { phase: 'rebooting', progress: 100 };
        return osNow();
      case 'os_set':
        if (MOCK_UPDATE !== 'hawkbit') throw 'METHOD_NOT_FOUND: no such method';
        if (typeof a.autoUpdates === 'boolean') autoUpdates = a.autoUpdates;
        if (typeof a.ring === 'string') ring = a.ring;
        return osNow();
      case 'robot_greeting':
        return { api_version: 70, daemon_version: 'mock', revision: null };
      case 'robot_mode':
        return { mode: 'walk', autonomous, flashlight };
      case 'start_driving':
        enabled = true;
        upAt = Date.now() + 3000;
        sitting = false;
        return yes;
      case 'robot_do':
        if (a.skill === 'sit_toggle') {
          sitting = !sitting;
          if (sitting) enabled = false;
          else enabled = true;
        }
        return yes;
      case 'robot_play':
        if (a.mode === 'autonomous') autonomous = !!a.on;
        if (a.mode === 'flashlight') flashlight = !flashlight;
        return { accepted: true, reason: null, over_ble: true };
      case 'robot_sound':
      case 'photo_take':
        return yes;
      case 'photo_list':
        return { photos: [] };
      case 'robot_vetbook':
        return vetbook;
      case 'robot_vetbook_note':
        vetbook.events.push({ at: Math.floor(Date.now() / 1000), kind: 'note', text: String(a.text) });
        return {};
      case 'system_services':
        return [
          { unit: 'robotd', state: 'active', identity: { service: 'robotd', version: '0.31.0' } },
          { unit: 'mediad', state: 'restarting', identity: null },
        ];
      case 'system_logs':
        return {
          unit: String(a.unit),
          lines: [`Dec 01 09:58:01 ${String(a.unit)}[412]: started`, '-- restarted --'],
          truncated: false,
        };
      case 'ensure_local_network':
        throw new Error('no video in the mock');
      default:
        return null;
    }
  }, { shouldMockEvents: true });
}
