# microduck-app

The phone app for **[Microduck](https://pollen-robotics.com/microduck)**,
Pollen Robotics' tiny biped robot. It sets a new duck up — scan the code on its
label, put it on wifi, name it, sign it in to Hugging Face — then shows whether
it is well, keeps its software up to date, and lets you drive it from your
thumb with its camera on screen.

iOS and Android, built with [Tauri](https://tauri.app).

<p align="center">
  <img src="docs/screenshots/my-ducks.png" width="23%" alt="My ducks: four ducks, three of them nearby">
  <img src="docs/screenshots/setup.png" width="23%" alt="Setting up a new duck: turn it on and wait for the quack">
  <img src="docs/screenshots/home.png" width="23%" alt="A resting duck, with a button to wake it up">
  <img src="docs/screenshots/vet-book.png" width="23%" alt="The vet book: distance walked, falls, pets and more">
</p>

## Looking for something else?

**To get a Microduck, or learn what it is, start at
[pollen-robotics.com/microduck](https://pollen-robotics.com/microduck).**

| If you want to… | go to |
|---|---|
| run and hack the robot itself | **[microduck](https://github.com/pollen-robotics/microduck)** — the daemons, the robot docs, and the design of this app's protocol |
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

So driving needs the phone to reach the duck directly on the wifi. Guest
networks, networks that keep their devices apart (client isolation), VPNs and
some phone hotspots block that, even with the phone and the duck on the same
network: setup and status still work over Bluetooth, but the video stays on
"Connecting to its eye…" and the joysticks stay off. Put both on the main wifi.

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

The app has no account, no advertising, no analytics and no tracking. The only
personal data it sends to Pollen Robotics is a help report, and only when you
choose to send one from **Get help**.

What a report contains, what it never contains, who can read it, how long it
is kept and how to have it deleted are in **section XI, "Mobile Apps", of
Pollen Robotics'
[personal data protection charter](https://pollen-robotics.com/personal-data-protection-charter/)**,
which is this app's privacy policy. The report itself is assembled in
[`src/robot/report.ts`](src/robot/report.ts), so the two can be checked
against each other; a change to what it sends changes the charter too.

To report a security issue, see [`SECURITY.md`](SECURITY.md).

## License

[Apache 2.0](LICENSE), like the robot itself.
