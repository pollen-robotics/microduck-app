# microduck-app

The phone app for a [microduck](https://github.com/pollen-robotics/microduck):
put the robot on a wifi network, update it, sign it in, see whether it is well,
and ask it to do the thing it knows.

The approach is written down in the daemon repo, before any of this existed:
[`docs/design/mobile-app.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/mobile-app.md).
The robot half of the same path is
[`app-path-design.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/app-path-design.md),
and it owns every question about the GATT surface, the routing table and
pairing.

**Right now this is the spike, not the app.** One screen that runs one pass —
scan, connect, subscribe, `hello`, `system.authenticate`, `system.info` — on a
real phone, reporting what it saw at each step. It exists to answer four
questions about the transport before any screen is designed, and it is meant to
be thrown away once they are answered (§6 of that page).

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
npm run tauri ios init
```

```bash
npm run ios:dev
```

Signing is already set: `bundle.iOS.developmentTeam` in `tauri.conf.json` is
the Pollen Robotics team, and `tauri ios init` bakes it into the generated
Xcode project. Without it Xcode refuses the build with *"Signing for
microduck-app_iOS requires a development team"*.

There is **one manual step in Xcode** that cannot be put in a config file:
select the project, then General → Frameworks, Libraries and Embedded Content,
and add **CoreBluetooth**. Without it the app builds and then finds no adapter.
`src-tauri/gen/apple/` is generated but not ignored, so committing it after that
step is what keeps the next person from repeating it.

Android needs a JDK and the Android SDK, neither of which is required for
anything yet.

## What is where

| | |
|---|---|
| `src-tauri/src/robot.rs` | The spike: the BLE session and the protocol, in Rust |
| `src-tauri/src/lib.rs` | Plugin registration and the one command the webview may call |
| `src/App.tsx` | The one screen, which renders a result and parses nothing |

**The protocol lives in Rust**, and that is the whole reason this is Tauri
rather than anything else. `tauri-plugin-blec` exposes the same handler to Rust
as to JS, so the app depends on the daemon's own `duck-ipc-proto` for the wire
types and `btd::framing` for the chunking, and drives the radio from the Rust
side. The webview never parses a robot reply. A protocol change fails this
build the same way it fails `btd`'s routing table — which is the property that
keeps a client from drifting from its server, and it is the one the Reachy Mini
app could not have.

Two consequences worth knowing before changing a dependency:

- **There are no `@mnlphlp/plugin-blec` npm bindings here, on purpose.** They
  are published only up to 0.12.0 while the crate is at 0.14. That mismatch is
  a real maintenance burden for an app that calls BLE from JavaScript, and it
  does not reach us at all.
- **There is no vendored `btleplug` patch either.** The CoreBluetooth crash on
  connect that the Reachy Mini app carries a patched copy of the crate for
  (deviceplug/btleplug#397) is fixed upstream in `btleplug` 0.13, which
  `tauri-plugin-blec` 0.14 is built on. Dropping below that version brings the
  crash back and the patch with it.

`btd` is a dependency for `framing` alone, and it drags `clap` and
`tracing-subscriber` in with it. Known; extracting `framing` into its own crate
is the fix, and it waits on this app existing so the extraction can be made
against a real list of what is used rather than a guess.
