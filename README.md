# microduck-app

The phone app for [Microduck](https://github.com/pollen-robotics/microduck),
Pollen Robotics' tiny biped robot. It sets a new duck up — scan the code on its
label, put it on wifi, name it, sign it in to Hugging Face — then shows whether
it is well, keeps its software up to date, and lets you drive it from your
thumb with its camera on screen.

iOS and Android, built with [Tauri](https://tauri.app).

## Looking for something else?

| If you want to… | go to |
|---|---|
| get a Microduck, or run and hack the robot itself | **[microduck](https://github.com/pollen-robotics/microduck)** — the daemons, the robot docs, and the design of this app's protocol |
| build or flash the robot's operating system | [microduck_yocto](https://github.com/pollen-robotics/microduck_yocto) |
| train the walking policies | [microduck_rl](https://github.com/pollen-robotics/microduck_rl) |
| race policies against each other | [microduck-arena](https://github.com/pollen-robotics/microduck-arena) and [microduck-challenges](https://github.com/pollen-robotics/microduck-challenges) |
| keep an eye on a duck from your Mac or Linux desktop | [microduck-companion](https://github.com/pollen-robotics/microduck-companion) |

Bugs in the robot's behaviour belong in
[microduck's issues](https://github.com/pollen-robotics/microduck/issues);
issues here are for the app.

## How it works

**The robot speaks Bluetooth Low Energy first.** Setup, status and updates all
go over BLE, because that is the link that works when the duck has no network
yet. Only driving uses wifi: video and the joystick go over WebRTC, to an
address the robot gives the app over the radio.

**The protocol lives in Rust, not in the web page.** The app depends on the
robot's own crates — `duck-ipc-proto` for the messages, `duck-ble` for the
chunking and the GATT UUIDs — so a protocol change in the daemon breaks this
build rather than a phone in somebody's hand. The webview draws screens and
calls a short list of commands; it never parses a robot reply.

| | |
|---|---|
| `src-tauri/src/link.rs` | Bytes: scan, connect, chunk, reassemble |
| `src-tauri/src/session.rs` | Reconnect, re-authenticate, match replies to requests |
| `src-tauri/src/commands.rs` | What the webview may call |
| `src-tauri/src/remembered.rs` | The robots this phone knows, by serial |
| `src-tauri/src/teleop.rs` | The joystick messages sent while driving |
| `src/screens/` | The screens (React) |

The design behind all this is in the robot repo:
[`mobile-app.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/mobile-app.md)
and
[`app-path-design.md`](https://github.com/pollen-robotics/microduck/blob/main/docs/design/app-path-design.md).

The app needs a robot running the Microduck OS image, version 0.18.5 or newer.

## Running it

```bash
npm install
```

On a desktop, which covers everything except the phone's Bluetooth stack:

```bash
npm run tauri dev
```

The tests, against an in-process Bluetooth mock — no robot needed:

```bash
cd src-tauri && cargo test --features mock
```

And the web side's:

```bash
npm test
```

Running on an iPhone or an Android phone, building a release, signing and
TestFlight are in [`docs/development.md`](docs/development.md); signing keys
and their expiry dates are in [`KEY_ROTATION.md`](KEY_ROTATION.md).

## Privacy

The app has no analytics, no tracking and no account of its own. It talks to
your duck over Bluetooth and wifi, and to the internet only for:

- **Get help**, and only when you press send: a report of the duck's state
  and recent logs, with what you typed, goes to Pollen Robotics so the team
  can help. It leaves out the Hugging Face username, the MAC addresses and
  the IPv6 address; it keeps the wifi network's name and the duck's local
  IPv4, since "it will not join the wifi" is what it is often for. What is
  collected is assembled in [`src/robot/report.ts`](src/robot/report.ts).
- **The Hugging Face Hub**, read anonymously, for the moves and policies a
  duck can download.
- **Signing the duck in to Hugging Face**, which happens on Hugging Face's own
  page; the duck, not the app, receives the sign-in.

Your ducks, their names and their setup codes stay on the phone (codes in the
iOS Keychain or Android Keystore). The duck's own anonymous usage data is a
setting of the duck's, which the app can turn off.

The privacy policy is section XI of Pollen's
[data protection charter](https://pollen-robotics.com/personal-data-protection-charter/).
To report a security issue, see [`SECURITY.md`](SECURITY.md).

## License

[Apache 2.0](LICENSE), like the robot itself.
