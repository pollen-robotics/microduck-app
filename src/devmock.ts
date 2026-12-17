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
 * `in-use`, `not-seen`, `stale-bond`, `code`, `too-old`, `bluetooth`) is a duck this
 * phone cannot reach, for that reason: the link starts down, and Get help
 * says why (`robot/reach.ts`).
 *
 * **`?mock=welcome`** is the welcome screen (My ducks) with `&ducks=0`, `1`
 * or `4` known ducks (`&fresh` adds a new one nearby; `&inuse` has the third
 * connected to something else; `&app=new` or `&app=required` says there is a
 * newer app). **`?mock=setup`** walks
 * the whole setup against a pretend new duck, which shows up after a couple
 * of sweeps and joins any network but "Neighbours" (wrong password). Scan
 * the QR code reads the new duck's label; `&nocamera` is a device without a
 * camera, which picks a photo of it instead. `&pack` / `&nopack`: whether it
 * came with the accessory pack; `&roller`: on its rollers. `&colour=lavender&pattern=stars`
 * dresses the pretend duck of `?mock` / `?mock=awake`.
 */

import { mockIPC } from '@tauri-apps/api/mocks';

const params = new URLSearchParams(location.search);
/** `?mock` alone is the duck asleep: an empty value must still count. */
export const MOCK = import.meta.env.DEV && params.has('mock') ? params.get('mock') || 'asleep' : null;
/** `&page=settings` and the like: the page the pretend duck opens on. */
export const MOCK_PAGE = MOCK !== null ? params.get('page') : null;
/** `&step=`: open a page part way through — setup at `power`, `pad` or
 *  `find`; Drive with the rollers popup (`roller`) or its swap clip (`swap`). */
export const MOCK_STEP = MOCK !== null ? params.get('step') : null;
/** `&cards`: the duck's accessory cards are set up already. Read by each page
 *  rather than kept, so frames side by side can each show their own. */
export const MOCK_CARDS = MOCK !== null && params.has('cards');
/** `&app=new` or `required`: a newer app is in the store. */
export const MOCK_APP = MOCK !== null ? params.get('app') : null;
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

/** The known ducks on the pretend welcome screen, one of each colour. */
const SAMPLE_DUCKS = [
  { name: 'Ducky-duck', serial: 'mock-1', colour: 'cream' },
  { name: 'Splash', serial: 'mock-2', colour: 'sky' },
  { name: 'Lilou', serial: 'mock-3', colour: 'lavender' },
  { name: 'Shadow', serial: 'mock-4', colour: 'graphite' },
];

export const NEW_DUCK = {
  address: 'mock-new', name: 'duck-7f3a', rssi: -60, serves_us: true, bonded: false, ipv4: null, connected: false,
};

export function installMock() {
  const welcomeDucks =
    MOCK === 'welcome'
      ? SAMPLE_DUCKS.slice(0, Number(params.get('ducks') ?? '0')).map((d) => ({
          name: d.name, address: `addr-${d.serial}`, serial: d.serial, ipv4: null, last_used: 0,
        }))
      : [];
  // Added to what is kept, not in place of it: the preview page runs several
  // pretend ducks side by side on one storage.
  const keep = (key: string, more: Record<string, string>) =>
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), ...more }));
  if (MOCK === 'welcome') {
    // Their colours and stickers, as setup would have kept them.
    keep('microduck.colours', Object.fromEntries(SAMPLE_DUCKS.map((d) => [d.serial, d.colour])));
    keep('microduck.patterns', { 'mock-2': 'bolts', 'mock-3': 'stars' });
  } else if (MOCK !== 'setup' && (params.has('colour') || params.has('pattern'))) {
    keep('microduck.colours', { mock: params.get('colour') ?? 'cream' });
    keep('microduck.patterns', { mock: params.get('pattern') ?? 'none' });
  }
  // `&pack`: it came with the accessory pack; `&nopack`: it did not.
  if (params.has('pack') || params.has('nopack'))
    localStorage.setItem(
      'microduck.pack',
      JSON.stringify({ ...JSON.parse(localStorage.getItem('microduck.pack') ?? '{}'), mock: params.has('pack') }),
    );
  let nfcTag = 0;
  /** Written and not yet read back: a queue, since development's double
   *  effects run two setups side by side. */
  const nfcWritten: string[] = [];
  let sweeps = 0;
  let looks: { colour: string; pattern: string } | null = null;
  let setupName = NEW_DUCK.name;
  let setupWifi: string | null = null;
  let enabled = MOCK === 'awake';
  let upAt = 0;
  let sitting = false;
  let autonomous = false;
  let laser = false;
  /** After `robot.rest`: limp until it is started again. */
  let resting = false;
  let soccer = false;
  /** `&roller`: on its rollers, as its card or the pad would have put it. */
  let rolling = params.has('roller');
  let flashlight = false;
  const yes = { accepted: true, reason: null };
  const AVAILABLE = { version: '0.7.0', build: '20261118090000', size: 184_000_000 };
  let installed = '20261101120000';
  let update: { phase: string; progress: number } =
    MOCK_UPDATE === 'downloading' ? { phase: 'downloading', progress: 42 } : { phase: 'idle', progress: 0 };

  const day = 86_400;
  const born = Math.floor(Date.now() / 1000) - 68 * day;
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
      powered_s: 412_000, torqued_s: 300_000, walking_s: 61_000, standing_s: 90_000, sitting_s: 120_000,
      in_hands_s: 8_000, fallen_s: 900, theremin_s: 1_200, singing_s: 300, starts: 140, ground_picks: 9,
      sit_downs: 310, stand_ups: 305, power_offs: 60, bus_drops: 4, missed_ticks: 120,
      lowest_volts: 6.42, highest_volts: 8.38,
      distance_m: 3_420, turned_rad: 9_000, boots: 96, updates: 7, falls: 41, soft_landings: 33,
      pickups: 212, wake_ups: 180, pets: 389, songs: 4, charges: 52, motor_reboots: 3,
      skills: { kick: 64, bow: 12 }, hottest_motor_c: 66, hottest_cpu_c: 71,
      tallies: { photos: 37, sounds: 512, beak_flaps: 2_040, gait_changes: 6, upside_down_s: 40, video_s: 5_400, remote_visits: 12 },
      lows: { closest_mm: 18 },
      highs: { top_speed_mps: 0.34, walk_streak_m: 212, tilt_survived_deg: 38, spin_dps: 410, on_one_charge_s: 9_400 },
    },
    last_version: '0.24.2',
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
      { at: born + 66 * day, kind: 'charge', text: 'charged' },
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
        if (MOCK === 'welcome') return welcomeDucks;
        if (MOCK === 'setup') return [];
        return [{ name: 'Ducky-Duck', address: 'mock', serial: null }];
      case 'look_around': {
        if (MOCK_REACH === 'bluetooth') throw 'Bluetooth is off. Turn it on to find your robot.';
        if (MOCK === 'welcome')
          return new Promise((done) =>
            setTimeout(
              () =>
                done({
                  // The last of four is switched off, to show a duck not found; with
                  // `&inuse`, the third is connected to something else.
                  known: welcomeDucks.map((robot, i) => ({
                    robot,
                    in_use: i === 2 && params.has('inuse'),
                    seen: i === 3 || (i === 2 && params.has('inuse')) ? null : { ...NEW_DUCK, address: robot.address, name: robot.name, bonded: true },
                  })),
                  new: params.has('fresh') ? [NEW_DUCK] : [],
                }),
              900,
            ),
          );
        if (MOCK === 'setup')
          return new Promise((done) =>
            setTimeout(() => done({ known: [], new: ++sweeps > 2 ? [NEW_DUCK] : [] }), 1200),
          );
        const robot = { name: 'Ducky-Duck', address: 'mock', serial: null };
        const seen = {
          address: 'mock', name: 'Ducky-Duck', rssi: -71, serves_us: true, bonded: true, ipv4: null, connected: false,
        };
        return { known: [{ robot, in_use: MOCK_REACH === 'in-use', seen: MOCK_REACH === 'not-seen' || MOCK_REACH === 'in-use' ? null : seen }], new: [] };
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
        return {
          mode: rolling ? 'roller' : 'walk',
          enabled: enabled && Date.now() >= upAt,
          slots: [],
          homed: !resting,
          sitting,
        };
      case 'can_scan':
        // A phone with a camera, unless `&nocamera`: then setup asks for a
        // photo of the QR code instead.
        return !params.has('nocamera');
      // The camera: allowed, and it reads the new duck's label
      // a moment after it opens.
      case 'plugin:barcode-scanner|check_permissions':
      case 'plugin:barcode-scanner|request_permissions':
        return { camera: 'granted' };
      case 'plugin:barcode-scanner|scan':
        return new Promise((done) =>
          setTimeout(() => done({ content: `md1:${NEW_DUCK.name}:${'ab'.repeat(32)}`, format: 'QR_CODE' }), 1500),
        );
      case 'plugin:barcode-scanner|cancel':
        return null;
      case 'select_robot':
        return null;
      case 'robot_chirp':
        return null;
      case 'set_name':
        setupName = String(a.name);
        return { name: setupName };
      case 'set_looks':
        looks = { colour: String(a.colour), pattern: String(a.pattern) };
        return looks;
      case 'net_scan':
        return new Promise((done) =>
          setTimeout(
            () =>
              done({
                networks: [
                  { ssid: 'Home-Wifi-5G', signal: 82, security: 'wpa_psk', saved: false },
                  { ssid: 'Home-Wifi', signal: 64, security: 'wpa_psk', saved: false },
                  { ssid: 'Neighbours', signal: 30, security: 'wpa_psk', saved: false },
                  { ssid: 'Office', signal: 20, security: 'enterprise', saved: false },
                ],
              }),
            1000,
          ),
        );
      case 'net_connect':
        return new Promise((done, fail) =>
          setTimeout(() => {
            if (a.ssid === 'Neighbours') return fail('The router refused the password.');
            setupWifi = String(a.ssid);
            done({});
          }, 2500),
        );
      case 'net_status':
        if (MOCK === 'setup')
          return setupWifi
            ? { state: 'connected', ssid: setupWifi, signal: 80, ip4: '192.168.1.42', ip6: null, mac: null, iface: 'wlan0' }
            : { state: 'disconnected', ssid: null, signal: null, ip4: null, ip6: null, mac: null, iface: 'wlan0' };
        return { state: 'connected', ssid: 'home', signal: 80, ip4: '127.0.0.1', ip6: null, mac: null, iface: 'wlan0' };
      case 'system_info':
        if (MOCK_REACH && UNREACHABLE[MOCK_REACH]) throw UNREACHABLE[MOCK_REACH];
        if (MOCK === 'setup') return { name: setupName, serial: 'mock-new', uptime_seconds: 30 };
        return { name: 'Ducky-Duck', serial: null, uptime_seconds: 3600, looks };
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
        return { api_version: 78, daemon_version: 'mock', revision: null };
      case 'robot_mode':
        return {
          mode: rolling ? 'roller' : 'walk',
          autonomous,
          flashlight,
          laser,
          soccer: { active: soccer },
        };
      case 'start_driving':
        resting = false;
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
      // A blank card touched a moment after each wait starts, a new one each
      // time; written, it reads back as what was written.
      case 'nfc_read':
        return new Promise((done) =>
          setTimeout(() => {
            // The read back after a write (the setup's 10 s one) is the card
            // just written; a wait for a card (30 s) is a new blank one.
            const value = a.timeoutS === 10 ? nfcWritten.shift() : undefined;
            if (value !== undefined) {
              done({ read: true, uid: `mock-tag-${nfcTag}`, records: [{ type: 'text', value }] });
              return;
            }
            nfcTag += 1;
            done({ read: true, uid: `mock-tag-${nfcTag}`, records: [] });
          }, 1200),
        );
      case 'nfc_write':
        nfcWritten.push(String(a.text));
        return new Promise((done) =>
          setTimeout(() => done({ written: true, uid: `mock-tag-${nfcTag}` }), 900),
        );
      case 'nfc_hold':
        // `&nohold`: a duck from before `nfc.hold` (v75).
        return !params.has('nohold');
      case 'robot_set_mode':
        // `&nosetmode`: a `btd` that does not route it, as today's.
        if (params.has('nosetmode'))
          return { accepted: false, reason: 'robot.setMode is not available over Bluetooth' };
        rolling = a.mode === 'roller';
        return yes;
      case 'stop_driving':
        // Stopped where it stands: still homed, the policy held.
        return yes;
      case 'robot_rest':
        // Its bedtime: sits, eases into the rest pose, goes limp — 4 s here.
        // As the robot: `enabled` stays (a policy is loaded); the seat, then
        // the servo reboot, which leaves it limp — `homed` false.
        sitting = true;
        resting = true;
        setTimeout(() => (sitting = false), 4_000);
        return yes;
      case 'robot_play':
        if (a.mode === 'autonomous') autonomous = !!a.on;
        if (a.mode === 'laser') laser = !!a.on;
        if (a.mode === 'soccer_auto') soccer = !!a.on;
        if (a.mode === 'flashlight') flashlight = !flashlight;
        return { accepted: true, reason: null, over_ble: true };
      case 'robot_sound':
      case 'photo_take':
        return yes;
      case 'photo_list':
        return { photos: [] };
      case 'robot_vetbook':
        return vetbook;
      case 'vetbook_share':
        return new Promise((r) => setTimeout(r, 1_500)).then(() => ({
          url: 'https://pollen-robotics-microduck-vetbook.hf.space/d/someone/mock-duck',
          image: 'https://pollen-robotics-microduck-vetbook.hf.space/d/someone/mock-duck/card.png',
          dataset: 'someone/mock-duck-vetbook',
          card: 'polaroid',
          listed: !!a.listed,
        }));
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
      case 'plugin:opener|open_url':
        // The browser stands in for the phone's: links open in a new tab.
        window.open(String(a.url), '_blank', 'noopener');
        return null;
      case 'ensure_local_network':
        throw new Error('no video in the mock');
      case 'plugin:app|version':
        return '0.11.0';
      default:
        return null;
    }
  }, { shouldMockEvents: true });
}
