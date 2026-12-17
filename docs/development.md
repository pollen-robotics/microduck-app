# Developing microduck-app

The phone app for a [microduck](https://github.com/pollen-robotics/microduck):
put the robot on a wifi network, update it, sign it in, see whether it is well,
and ask it to do the thing it knows.

The approach is written down in the daemon repo, before any of this existed:
[`docs/design/mobile-app.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/mobile-app.md).
The robot half of the same path is
[`app-path-design.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/app-path-design.md),
and it owns every question about the GATT surface, the routing table and
pairing.

The spike that came first has served its purpose and is gone (§6): it ran green
on an iPhone and reported an ATT MTU of 515, so replies come back 512 bytes at a
time rather than 20. What is here now is the session layer §4 calls the app's
actual core, and the screens on top of it.



## Running it

First, in any fresh clone — `node_modules` is not in the repo, and the `tauri`
command every script below shells out to lives in it:

```bash
npm install
```

On a desktop, which exercises everything except the phone's Bluetooth stack:

```bash
npm run tauri dev
```

On an iPhone, once per clone:

```bash
./scripts/ios-init.sh
```

```bash
npm run ios:dev
```

Signing is already set: `bundle.iOS.developmentTeam` in `tauri.conf.json` is
the Pollen Robotics team, and `tauri ios init` bakes it into the generated
Xcode project — as it does `minimumSystemVersion`, which is 15.0 because Xcode
26 refuses to build for anything older. Without it Xcode refuses the build with *"Signing for
microduck-app_iOS requires a development team"*.

**There is no manual Xcode step.** The plugin's README says to add the
CoreBluetooth framework by hand in the project settings; `bundle.iOS.frameworks`
does it instead, and `otool -L` on the built binary confirms it is linked.
`NSBluetoothAlwaysUsageDescription` comes from `src-tauri/Info.ios.plist`, which
the CLI merges into the generated `Info.plist` at build time — not at `init`, so
do not go looking for it in the freshly generated project.

Everything under `src-tauri/gen/apple/` therefore reproduces from those two
files and is gitignored. Delete it and re-run `ios init` whenever the config
changes: the team and the framework are baked into the Xcode project at
generation time, so an already-generated project will not pick them up.

**The app icon** is `app-icon.png` (the microduck head sticker on a square
canvas). Everything in `src-tauri/icons/` is generated from it:

```bash
uv run --with pillow scripts/make-icons.py
```

It runs `tauri icon`, then flattens the iOS icons (App Store Connect rejects an
alpha channel) and shrinks the Android foreground into the adaptive icon's safe
zone (launchers crop it to a circle). The init scripts copy `icons/ios/` and
`icons/android/` into the generated projects.

**The privacy manifest** is `src-tauri/PrivacyInfo.xcprivacy`, and
`scripts/ios-init.sh` adds it to the app's resources. It declares the data in
the Get help report, and must say the same thing as the App Privacy label in
App Store Connect and section XI of Pollen's
[data protection charter](https://pollen-robotics.com/personal-data-protection-charter/).
A change to what the report sends changes all three.

**iOS 27 needs the scene manifest in `Info.ios.plist`.** Built with the iOS 27
SDK, an app that has not adopted the scene lifecycle is stopped by UIKit as it
launches. `tao` implements scenes but only registers its delegate when the
manifest says `UIApplicationSupportsMultipleScenes` — `false` crashes exactly
like no manifest at all.

To check the toolchain without a phone:

```bash
npm run ios:sim
```

**Build from the terminal, not from Xcode's run button.** Tauri's generated
build phase calls bare `npm`, and Xcode runs build phases under a sanitised
PATH: it has `/usr/local/bin` and not `/opt/homebrew/bin`, where Homebrew puts
node on Apple Silicon. From the GUI that fails with `npm: command not found`
partway through an otherwise fine build. `npm run ios:dev` inherits the shell's
PATH and does not care. The script is generated from Tauri's own template into
a directory this repo regenerates, so there is nothing here to patch.

`npm run ios:xcode` opens Xcode anyway, for the times only Xcode will do — the
device console, or a signing dialog. Symlinking node and npm into
`/usr/local/bin` is what makes its run button work.

## An app that stands on its own

`npm run ios:dev` builds against `devUrl`: the webview loads the page from Vite
on this machine, so the app on the phone is a white screen the moment the dev
server stops. The build that needs nothing is the release one, which compiles
`dist/` into the binary instead.

```bash
npm run tauri ios build -- --export-method debugging
```

That leaves a signed `.ipa` at `src-tauri/gen/apple/build/arm64/microduck.ipa`.
Install it by dropping it on the phone in Xcode's Window → Devices and
Simulators, then unplug — it keeps working until the development profile
expires, which is a year out on the Pollen team rather than the seven days a
free Apple account gives.

**To reach somebody else's iPhone it has to be TestFlight**, and that is the
whole reason the Android job uploads an APK: there is no file to send here.
`--export-method app-store-connect` produces the build to upload, App Store
Connect wants `com.pollen-robotics.microduck` registered against it, and
every upload needs a `--build-number` above the last.

CI does all of that, and **two things start it, both of them somebody saying
so.** By hand:

```bash
gh workflow run testflight.yml
```

Or by publishing a GitHub release, which is the same sentence said in public —
that is the one to use when the build is meant to go to testers, because the
release is where they read what changed:

```bash
gh release create v0.2.0 --generate-notes
```

`release: published` rather than `push: tags`, because a tag is cheap and gets
pushed for all sorts of reasons while publishing a release is the act this job
is for — and because the two would double-fire and burn a build number on a
build already going up. A draft fires nothing until it is published.

**Bump `version` in `tauri.conf.json`, commit it, then tag that commit.** That
field is the single source of truth: it is what gets compiled in and what
TestFlight shows people, and a release is checked against it before anything
is built. Tag `v0.2.0` against a config still saying `0.1.0` and the job stops
there and says so, which is cheaper than finding out in TestFlight where the
fix is another build number and a tester holding one of two `0.1.0`s.

Nothing runs on an ordinary push, because every upload burns a build number
Apple will not take twice. The build number is the workflow's run number, which
only ever goes up and keeps counting across both triggers. The six secrets it
signs with, when they expire and how to replace one are in
[`KEY_ROTATION.md`](../KEY_ROTATION.md).


## Telling people there is a new version

The app cannot update itself; the stores do that. It shows a popup on My ducks
whose button opens its store page (`src/robot/appUpdate.ts`), from a public
file it reads at most once a day: `latest.json` in the Hugging Face dataset
`pollen-robotics/microduck-app-release`.

```json
{
  "ios": { "latest": "0.12.0", "url": "https://apps.apple.com/app/id…" },
  "android": { "latest": "0.12.0", "url": "https://play.google.com/store/apps/details?id=…" }
}
```

**The file is written by `app-release.yml`**, which looks at the two public
listings every six hours and publishes what they say. So putting a version on
the App Store and on Google Play stays a thing done by hand, and the popup
follows once people can really install it, each platform in its own time. To
not wait for the next look:

```bash
gh workflow run app-release.yml
```

Google has no public API for this, so the version is read out of the Play
page. If that page changes the job goes red and the file keeps what it said.

It needs the dataset to exist and be public, and one secret, `HF_TOKEN`: a
fine-grained Hugging Face token that can write to that dataset and nothing
else.

`scripts/app-minimum.json` is the one part decided by hand: an app older than
the version there is told on every launch that it is no longer supported. It
can still be used. `null` is no minimum. `node scripts/app-release.mjs` shows
what would be published.

The app opens only links on `apps.apple.com`, `testflight.apple.com` and
`play.google.com`, whatever the file says.


## Android

**To give the app to somebody else, take the APK off CI.** Every push builds a
debug-signed one and uploads it as an artifact — download it from the run and
send them the file. It installs by tapping it, once their phone is set to allow
that. This is the reason the Android job exists: iOS needs TestFlight and an
Apple account to reach another person's phone, and Android needs a file.

**On a release the APK is attached to it**, which is the Android half of the
same event that sends iOS to TestFlight:

```bash
gh release download v0.2.0 --pattern '*.apk'
```

The artifact above is still there for every other commit, but it is called the
same thing on every run, carries no version and expires after ninety days. A
release asset is permanent and says which build it is — which is what somebody
asking for "the APK for v0.2.0" actually needs. It is named after the release
rather than after `tauri.conf.json`, because keeping those two in step is
`testflight.yml`'s guard and one rule in two files would drift.

`-debug` stays in the filename because it is true and because of what it costs
later: a debug-signed APK cannot go to Play, and cannot be upgraded in place by
a differently-signed build. A tester moving from the APK to the Play build
uninstalls first. Debug-signed is still the right trade for "try this and tell
me what breaks".

**For Play, a release also gets an AAB**, `microduck-<version>-arm64.aab`,
signed with the upload key once its secrets exist — how to make that key,
what Google does with it and how to replace it is in
[`KEY_ROTATION.md`](../KEY_ROTATION.md#android-the-upload-key). CI only builds and
attaches it; uploading it in the Play Console is done by hand. A release build
has to be tried on a phone before it goes anywhere: it is minified by R8 and
checked more strictly than the debug one, so "the APK works" says nothing about
it.

arm64 only, which is every Android phone since about 2017 — and `minSdkVersion`
is 26, from the same year, so the other ABIs would be weight nobody installs.

To build one locally you need a JDK 17 and the Android SDK with an NDK, plus
`ANDROID_HOME` and `NDK_HOME` pointing at them. Then:

```bash
./scripts/android-init.sh
```

```bash
npm run tauri android build -- --debug
```

**Use that script rather than `tauri android init`.** The generated project is
written from a template every time, so anything edited inside
`src-tauri/gen/android/` is lost on the next init — and the one thing that has
to be there is easy to miss, because its absence is not a build failure. Android
has blocked plaintext HTTP since API 28, and `mediad` signals over `ws://` on an
address that cannot have a certificate, so without the patch the drive screen
fails with a WebSocket error and no other clue — and the template permits it in
debug builds only, so the debug APK working proves nothing about the Play
build. The script also wires release signing and lifts the plugins' compileSdk
to the 36 Tauri now requires, both of which only a release build trips over. It
is safe to re-run.

The BLE permissions need nothing: `tauri-plugin-blec` declares them in its own
manifest and Android's merger folds them in. It does set the floor, though —
`minSdkVersion` is 26 (Android 8.0) in `tauri.conf.json` because the plugin
declares that and Tauri's default of 24 is lower, which the manifest merger
refuses rather than silently accepts.

## What is where

| | |
|---|---|
| `src-tauri/src/link.rs` | Bytes: scan, connect, chunk, reassemble |
| `src-tauri/src/session.rs` | The core: reconnect, re-authenticate, correlate by id |
| `src-tauri/src/commands.rs` | The short list the webview may call |
| `src/screens/` | The screens, which render results and parse nothing |
| `src-tauri/src/remembered.rs` | The robots this phone knows, and how a sighting is matched to one |
| `src/robot/hub.ts` | The one exception, and it is not a robot reply: the Hub's catalogue, read from the phone. A port of the policy playground's `hub.ts` |

**An open robot is two things: is it well, and drive it.** For the first
release the robot view is what somebody opening a duck came for, and nothing
else is reachable from it:

| page | what it is |
|---|---|
| status (`Status.tsx`) | `robot.health`'s verdict and reason, then the readings behind it as tiles — battery, servo and board temperatures and throttling, the control loop, servos, IMU, wifi, software — read live over BLE every 3 s. The verdict is the robot's; no thresholds are invented here. A banner when a newer OS is published |
| drive (`Drive.tsx`) | The video and a thumb stick over WebRTC, and one button labelled from `robot.state`: *Stand up*, *Start walking*, *Sit down* (`sit_toggle`, as the pad does when it goes away), *Stand up* again |
| software (`Software.tsx`) | Reached from the status page: checks on arrival, installs a newer build, shows both slots the way the robot's 8090 page does, and boots the other one |

The older screens — moves and the Hub (`Play.tsx`), the set-up menu
(`Setup.tsx`), the robot page (`Robot.tsx`), logs, gaits, daemons — are still in
`src/screens/` and unreachable until they get the same treatment.

**This app needs a robot on 0.18.5 or newer** (`API_VERSION` 49). It says so
and stops rather than degrading: every screen can then treat a field as
present, a method as routed and a reply as the shape the daemon defines,
instead of each one carrying its own guess about what an older robot might
have sent.

The cost, stated rather than hidden: a robot below that **cannot be updated
from the phone**, because the phone will not talk to it. `duckctl os apply`
reaches it over the same radio, and the refusal says so.

**Every robot runs the `microduck_yocto` image, and software means the OS.**
The image has two root filesystem slots; an update (`os.apply`) downloads a
signed bundle into the one not booted and reboots into it, and the bootloader
falls back by itself if it does not come up. Going back is `os.switch`, a
reboot into the other slot, or installing an older build by name. The daemon
ships inside the image, so the app has no daemon-only update: that path
(`update.*`) is for dev boards, from `robotctl`. Nothing streams, so the
software screen polls `os.status` through the reboot and reads `last_result`
when the robot is back (`updater-design.md` §11 in the daemon repo).

**From image 1.5.0 the robot also updates itself**, from Pollen's hawkBit
fleet server (`docs/agents/hawkbit.md` in `microduck_yocto`): it installs in
the background and never reboots, so the new version starts at the next
restart. Its `os.status` then carries `auto_updates` and `ring`, and the
software screen shows the owner's switch (`os.set`, API v73): automatic
updates off, and the early (beta) ring. **A 1.4.2 robot has neither field,**
which means "no switch", not "off": the app shows it the screen it always had
and never calls `os.set` on it. A build already in the other slot and healthy
is offered as a restart (`os.switch`), which needs no network, on either.

**Two transports, and they are not rivals.** Everything except `drive` goes
over BLE, which is the one that works when the robot has no network — the case
the radio exists for. `drive` needs a network by definition, and gets the
address to use from `net.status` over the radio. The protocol is the daemon's
on both: even the twists sent down WebRTC's datachannel are built in
`src-tauri/src/teleop.rs` from `duck-ipc-proto`, so the webview moves bytes it
did not compose.

**Where the app opens depends on what the phone knows.** With no known robot it
opens on the setup wizard (`Wizard.tsx`): find a robot that is switched on,
**scan the QR code on its label**, hear it quack to be sure it is the right
one, put it on wifi, name it, and optionally sign it in. The QR is the only
thing a person is meant to know about; the **PIN** — the last six digits of the
serial on the same label, since daemon 0.18.8 — is its typed backup, one quiet
tap away on a phone and the whole form on a desktop with no camera. Both are
"the code" in everything the app says. It is remembered with the robot, so
opening it again is one tap; a card asks again only if the robot refuses it.
Signing in copies the device code and opens Hugging Face's page over the app
(`tauri-plugin-auth-session`: ASWebAuthenticationSession, Chrome Custom Tabs),
while the robot does the waiting. Each step reads the robot first, so a robot that is
already on a network is not asked again, and a half-set-up robot can go
through it again safely.

**Development authenticated BLE mode.** Against a robot started with a provisioned
`btd --secure-psk-file`, the same field accepts a `md1:ROBOT_ID:64_HEX_CHARACTERS` setup code,
pasted or scanned on a phone from the QR `robotctl system setup-code` prints (`Scanner.tsx`). The
id is the robot's first name, so setting up a new duck can start from the scan: the app opens the
robot advertising that name.
The app completes the shared Noise handshake before any API call and encrypts BLE requests and
replies, including Wi-Fi credentials. Once a code has worked, it is kept in the iOS Keychain or
the Android Keystore under the robot's serial (`setup_code.rs`), so it is pasted once; it is never
written to `robots.json`. For camera and control, native Rust
authenticates and encrypts a tunnel to the opt-in `duck-gateway` while the webview uses a one-use
loopback WebSocket. The robot-side setup procedure is in
`microduck/docs/robot/authenticated-app-mvp.md` on the matching draft branch. This development
mode was exercised with the debug Android app on a face-board-v1 beta robot. Android now completes
its system pairing dialog from inside the app before opening protected GATT attributes; cancelling
or correcting a wrong setup code can be retried from the access-code form. The matching daemon
marks non-connectable busy broadcasts and clears abandoned phone sessions after disconnects.
Camera/control sessions close when the app is hidden or their connection fails, and reconnecting
starts with zero joystick input. The robot's own deadman remains the backstop when messages stop.
See the robot-side guide for measured hardware results and remaining iPhone/production validation.

With known robots it opens on **My ducks** (`Ducks.tsx`): one card per robot,
saying whether it is nearby, and a banner when a robot nobody has set up is in
range. A robot is never opened without a tap, even when there is only one:
opening by itself suits somebody with one duck and gets in the way of anybody
with two.

The **serial** is the identity — it is the only handle that survives both a
rename and a change of Bluetooth address — and the address is a cache
(`remembered.rs`). A sighting is matched to a known robot by its address, or
by its name when the address has moved; the tap then connects insisting on
the serial, so a board that answers at a remembered address and is not that
robot is refused by name rather than silently adopted. The IPv4 each robot
advertises is kept beside it, for reaching a known robot over wifi later.

Tests come in two kinds. The session's run against `blec`'s in-process mock, so
a dropped link is an ordinary test rather than something only a board can show
you. The command layer's need no radio at all — they pin how a JSON-RPC envelope
becomes a typed value, which is where a wrong answer looks like a broken robot.

```bash
cargo test --features mock
```

The whole suite is a third of a second: the session tests run on a paused
clock, so a four-second scan budget and a fifteen-second call budget cost
nothing to wait out.

Run clippy the way CI does before pushing, **including the feature** — without
it the test modules are not compiled and their lints are not checked:

```bash
RUSTFLAGS="-D warnings" cargo clippy --all-targets --features mock
```

**The protocol lives in Rust**, and that is the whole reason this is Tauri
rather than anything else. `tauri-plugin-blec` exposes the same handler to Rust
as to JS, so the app depends on the daemon's own `duck-ipc-proto` for the wire
types and `duck-ble` for the chunking and the GATT UUIDs, and drives the radio from the Rust
side. The webview never parses a robot reply. A protocol change fails this
build the same way it fails `btd`'s routing table — which is the property that
keeps a client from drifting from its server, and it is the one the Reachy Mini
app could not have.

Three consequences worth knowing before changing a dependency:

- **There are no `@mnlphlp/plugin-blec` npm bindings here, on purpose.** They
  are published only up to 0.12.0 while the crate is at 0.14. That mismatch is
  a real maintenance burden for an app that calls BLE from JavaScript, and it
  does not reach us at all.
- **There is no vendored `btleplug` patch either.** The CoreBluetooth crash on
  connect that the Reachy Mini app carries a patched copy of the crate for
  (deviceplug/btleplug#397) is fixed upstream in `btleplug` 0.13, which
  `tauri-plugin-blec` 0.14 is built on. Dropping below that version brings the
  crash back and the patch with it.

- **There is one patched crate, `src-tauri/swift-rs`, and without it a release
  build does not link.** Tauri reaches UIKit through `swift-rs`, and Xcode 27's
  SwiftPM internalises the `@_cdecl` entry points of its Swift runtime under
  `-O`: the four C symbols the Rust half calls come out local, so the release
  link of the iOS dylib ends in `Undefined symbols … _release_object`. Debug is
  built without `-O` and links, which is why `ios:sim` and `ios:dev` never
  showed it — it is a failure that exists only on the build you ship. 1.0.8
  already promotes such symbols back with `llvm-objcopy`, but sweeps only the
  object of the package being built, and the runtime sits in a separate
  `SwiftRs.o` it skips (Brendonovich/swift-rs#81). That directory is 1.0.8 with
  the few lines that extend the sweep to it — a copy rather than a pin on
  somebody's fork, because a build script runs on every machine that builds
  this and on CI, and what runs there should be readable here. **Delete it when
  swift-rs publishes past 1.0.8**, and let CI's iOS release build say whether
  it was still carrying its weight.

The app depends on `duck-ipc-proto` and `duck-ble`, and on nothing else of the
daemon's. `duck-ble` was extracted from `btd` for this: depending on the daemon
for the chunking meant carrying `clap` and `tracing-subscriber` into an iPhone
binary for the sake of one module. It also means the advertisement's address is
decoded by the robot's own code rather than by a copy here — which is what the
crate's own header asks for, and what this app got wrong until it existed.
