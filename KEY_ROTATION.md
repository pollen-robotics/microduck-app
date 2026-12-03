# Key rotation

Everything a build is signed with, where each piece came from, and what to do
when one expires or has to be replaced. The companion to this is
[`reachy-mini-desktop-app/KEY_ROTATION.md`](https://github.com/pollen-robotics/reachy-mini-desktop-app/blob/develop/KEY_ROTATION.md);
the last section says where the two part company and why.

## What this repo signs, and what it deliberately does not

microduck-app is a phone app, and that decides the whole list.

- **No Tauri updater key.** Nothing here updates itself. A phone app is
  replaced by the store or by a cable, so there are no update bundles to sign
  and no public key baked into `tauri.conf.json`.
- **No Developer ID certificate.** That one signs macOS apps distributed
  outside the App Store. There is a Developer ID Application certificate in
  the Pollen keychain and it has nothing to do with this repo.
- **No Windows certificate.** There is no Windows build.
- **The Android APK is signed by nobody in particular.** The one CI uploads
  on every push is debug-signed with the keystore Gradle generates on the
  runner, which is why it installs from a file and why it can never go to
  Play. The AAB for Play is signed with the upload key — see
  [Android: the upload key](#android-the-upload-key).

So for iOS: one certificate, one provisioning profile, one API key, and the six
secrets that carry them. Android adds one keystore and four secrets.

## The inventory

| secret | what it is | comes from |
|---|---|---|
| `IOS_CERTIFICATE` | Apple Distribution certificate **and its private key**, as a base64 `.p12` | Keychain Access or Xcode, exported from the Mac that made the CSR |
| `IOS_CERTIFICATE_PASSWORD` | the passphrase set during that export | invented at export time, stored nowhere else |
| `IOS_MOBILE_PROVISION` | App Store provisioning profile, base64 | Developer portal → Profiles |
| `APPLE_API_ISSUER` | Issuer ID, a UUID | App Store Connect → Users and Access → Integrations |
| `APPLE_API_KEY` | Key ID, ten characters — **not** the key file | the same page |
| `APPLE_API_KEY_P8` | the `AuthKey_<KeyID>.p8` private key, base64 | downloadable exactly once, at creation |

`APPLE_DEVELOPMENT_TEAM` is not a secret: `4KLHP7L6KP` sits in
`tauri.conf.json` and is public in every build.

**The first three names are not ours to choose.** The Tauri CLI reads
`IOS_CERTIFICATE`, `IOS_CERTIFICATE_PASSWORD` and `IOS_MOBILE_PROVISION` for a
mobile build and `APPLE_CERTIFICATE`/`APPLE_CERTIFICATE_PASSWORD` for a
desktop one. The desktop app uses the second pair for exactly that reason, and
neither repo is free to align with the other.

## Dates

| what | when | what happens |
|---|---|---|
| Apple Distribution certificate `78D79C…E74D` | **2027-09-22** | CI cannot sign; every upload fails |
| App Store provisioning profile | **2027-09-22** | same day, because a profile cannot outlive the certificate it embeds |
| Development profile, for cable installs | 2027-09-15 | the build on your own phone refuses to launch |
| App Store Connect API key | never | expires only when revoked by hand |

A TestFlight build already delivered keeps working for 90 days regardless; the
dates above are about making new ones.

There is a second Apple Distribution certificate on the account,
`E7078C…17A8`, expiring 2027-05-07. **Its private key is on nobody's machine
here** — it was issued from a CSR made elsewhere, which is why a new one had
to be created. Do not select it when making a profile. Revoking it is safe
from this repo's point of view and is the tidy thing to do once you know no
other pipeline signs with it.

## Rotating the distribution certificate

A team may hold more than one Apple Distribution certificate, so **add the new
one before revoking the old** and nothing is ever unsigned.

Generate the request on the machine that will hold the key: Keychain Access →
Certificate Assistant → Request a Certificate From a Certificate Authority,
email filled in, CA Email blank, **Saved to disk**.

Upload that CSR at
[developer.apple.com/account/resources/certificates](https://developer.apple.com/account/resources/certificates)
→ `+` → **Apple Distribution**, download the `.cer`, double-click it.

```bash
security find-identity -v | grep "Apple Distribution"
```

**That command is the whole test.** `find-identity` lists only certificates
whose private key is present. A certificate that shows up under
`find-certificate` but not here is the public half alone — Keychain Access
will grey out `.p12` on export, and no amount of retrying fixes it, because
the key is on whichever Mac made the request.

Export it from **My Certificates** (not "Certificates" — that view lists the
keyless ones too), format Personal Information Exchange, or from Xcode →
Settings → Accounts → Manage Certificates → right-click → Export Certificate.
Generate the passphrase rather than inventing one; nothing saves it for you.

```bash
openssl rand -base64 18
```

Check both halves made it into the file before spending a secret on it.

```bash
openssl pkcs12 -in ~/Downloads/Certificates.p12 -nokeys | openssl x509 -noout -subject
```

```bash
openssl pkcs12 -in ~/Downloads/Certificates.p12 -nocerts -noout
```

The first prints the subject, the second completes silently. Then:

```bash
base64 -i ~/Downloads/Certificates.p12 | gh secret set IOS_CERTIFICATE
```

```bash
gh secret set IOS_CERTIFICATE_PASSWORD
```

```bash
rm ~/Downloads/Certificates.p12
```

**A new certificate means a new profile**, because the profile names the
certificate it trusts. Do that next, before triggering anything.

## Rotating the provisioning profile

[Profiles](https://developer.apple.com/account/resources/profiles) → `+` →
**App Store Connect** under Distribution → App ID
`com.pollen-robotics.microduck` → pick the certificate you just made, which is
the one dated today rather than its identically-named twin → download.

```bash
base64 -i ~/Downloads/Microduck_Provisioning_Profile.mobileprovision | gh secret set IOS_MOBILE_PROVISION
```

Then verify it, because "profile embeds a certificate whose key CI does not
have" is a failure that only shows up at the signing step of a long job:

```bash
security cms -D -i ~/Downloads/Microduck_Provisioning_Profile.mobileprovision > /tmp/prof.plist
```

```bash
plutil -extract Entitlements.application-identifier raw /tmp/prof.plist
```

```bash
plutil -extract DeveloperCertificates.0 raw -o - /tmp/prof.plist | base64 -d | openssl x509 -inform der -noout -fingerprint -sha1
```

The identifier must read `4KLHP7L6KP.com.pollen-robotics.microduck`, and that
fingerprint must equal the one `security find-identity -v` prints for the
certificate you exported. If they differ, the wrong certificate was selected
in the portal.

One more check, which distinguishes a distribution profile from a development
one — the command failing is the correct outcome:

```bash
plutil -extract ProvisionedDevices raw /tmp/prof.plist
```

A distribution profile has no device list. If that prints devices, an App
Store upload will be rejected.

## Rotating the API key

[App Store Connect → Users and Access → Integrations](https://appstoreconnect.apple.com/access/integrations/api)
→ Team Keys → `+`, role **App Manager**. The Issuer ID is at the top of the
page, the Key ID is in the list, and the `.p8` downloads once and only once.

```bash
openssl pkey -in ~/Downloads/AuthKey_XXXXXXXXXX.p8 -noout && echo "valid private key"
```

```bash
gh secret set APPLE_API_ISSUER
```

```bash
gh secret set APPLE_API_KEY
```

```bash
base64 -i ~/Downloads/AuthKey_XXXXXXXXXX.p8 | gh secret set APPLE_API_KEY_P8
```

`APPLE_API_KEY` is the ten-character Key ID. The file goes in
`APPLE_API_KEY_P8`, and the workflow writes it to a directory it points
`API_PRIVATE_KEYS_DIR` at — altool insists on finding a file named
`AuthKey_<KeyID>.p8`, which is why the id is a separate secret rather than
something read out of the key.

**This key signs as well as uploads, so revoking it stops the build and not
just the delivery.** `tauri ios build` reads the same three variables, and
finding them changes what it does: build and archive skip codesigning, and the
export signs with `-allowProvisioningUpdates` and these credentials.

The other path — manual signing from `IOS_CERTIFICATE` and
`IOS_MOBILE_PROVISION` alone — does not work with this CLI at all, on any
machine. Tauri edits `project.pbxproj` to add the signing settings and puts
`PROVISIONING_PROFILE_SPECIFIER` *outside* the target's `buildSettings`, past
its closing brace:

```
    VALID_ARCHS = arm64;
    CODE_SIGN_STYLE = Manual;
  };
    PROVISIONING_PROFILE_SPECIFIER = "47abdcb0-…";
  name = debug;
```

Xcode does not read it there, so the target has no profile and the build stops
with `"microduck-app_iOS" requires a provisioning profile` — while the
certificate, the profile, the team and the identifier are all correct and all
check out individually. That is the trap: every test you would run to find the
cause comes back clean. Upstream as
[tauri-apps/tauri#14462](https://github.com/tauri-apps/tauri/issues/14462),
open since November 2025, along with
[#15740](https://github.com/tauri-apps/tauri/issues/15740) and
[#15741](https://github.com/tauri-apps/tauri/issues/15741) on the same helper.

So if a rotation ever leaves the API key out, that error is what you will see,
and the certificate is not what is wrong.

Revoke the old key only once a run has succeeded on the new one.

## After any rotation

```bash
gh secret list
```

```bash
gh workflow run testflight.yml
```

The build is the test. It signs with `IOS_CERTIFICATE` against
`IOS_MOBILE_PROVISION` and then authenticates to Apple with the API key, so a
green run has exercised every secret in this file. A red one names which:
signing fails in **Build and sign**, credentials fail in **Upload to App Store
Connect**, and the IPA is kept as an artefact either way.

## Android: the upload key

**Two keys, and only one of them is ours.** With Play App Signing, Google
generates and keeps the *app signing key* — the one phones check, which can
never change. We hold the *upload key*, which only proves to Google that an
upload came from us. Lose it or leak it and the Play Console resets it; nothing
installed on a phone notices. That is why this is the least frightening key in
this file, and why there is no reason to keep it anywhere but CI and one backup.

| secret | what it is |
|---|---|
| `ANDROID_UPLOAD_KEYSTORE` | the upload keystore (`.jks`), base64 |
| `ANDROID_KEYSTORE_PASSWORD` | its password |
| `ANDROID_KEY_ALIAS` | the key's alias inside it — `upload` below |
| `ANDROID_KEY_PASSWORD` | the key's own password; the same as the keystore's for a PKCS12 keystore, which is what keytool makes |

`scripts/android-init.sh` wires Gradle to read these (as `ANDROID_KEYSTORE_PATH`
and the rest) for release builds only. CI's `android-play` job builds the AAB
on a published release, checks it is signed and attaches it to the release.
While `ANDROID_UPLOAD_KEYSTORE` is unset that job warns and does nothing.

### Creating it

Generate the password first, because keytool asks for it and nothing saves it
for you:

```bash
openssl rand -base64 18
```

```bash
keytool -genkeypair -v -keystore microduck-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Pollen Robotics, O=Pollen Robotics, C=FR"
```

Give it the same password twice when asked. Then check it opens and note the
certificate's fingerprint, which is what the Play Console shows for the upload
key and how you will recognise this one later:

```bash
keytool -list -v -keystore microduck-upload.jks -alias upload | grep SHA256
```

**Back it up before anything else**: the `.jks` and its password in the team's
password manager. GitHub secrets cannot be read back.

```bash
base64 -w0 microduck-upload.jks | gh secret set ANDROID_UPLOAD_KEYSTORE
```

(`base64 -i microduck-upload.jks` on macOS.)

```bash
gh secret set ANDROID_KEYSTORE_PASSWORD
```

```bash
gh secret set ANDROID_KEY_PASSWORD
```

```bash
gh secret set ANDROID_KEY_ALIAS --body upload
```

```bash
rm microduck-upload.jks
```

### The first upload registers it

Nothing on Google's side knows this key until an AAB signed with it is uploaded.
The first upload of an app has to be done by hand. Take the AAB off a release
(`gh release download v0.9.3 --pattern '*.aab'`), or build one without a
release by running the workflow by hand and downloading its artifact:

```bash
gh workflow run ci.yml --ref main
```

```bash
gh run download --name microduck-play-aab
```

That run is also the check that the four secrets work. Then in the Play Console
create the app, open **Testing → Internal testing → Create release**, accept
Play App Signing with a Google-generated key, and drop the AAB in. From then on
Play accepts only AABs signed with this upload key.

The app's id on Play is `com.pollen_robotics.microduck`, underscore — Android
does not allow `-` in a package name and Tauri replaces it. It is fixed forever
at that first upload.

### Rotating it

Only when it is lost or leaked; it has no expiry worth planning around. Create a
new keystore as above, then export its certificate:

```bash
keytool -export -rfc -keystore microduck-upload.jks -alias upload -file upload-certificate.pem
```

Play Console → the app → **Setup → App signing → Request upload key reset**,
attach `upload-certificate.pem`. Google takes a day or two; replace the four
secrets once it confirms, not before, or the next upload is refused.

### Building one by hand

```bash
export ANDROID_KEYSTORE_PATH=/path/to/microduck-upload.jks ANDROID_KEYSTORE_PASSWORD=… ANDROID_KEY_ALIAS=upload
```

```bash
./scripts/android-init.sh && npm run tauri android build -- --aab --target aarch64
```

```bash
jarsigner -verify src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab
```

`jar verified.` is the answer you want; `jar is unsigned.` means the variables
were not set when Gradle ran.

## Where this differs from the desktop app's procedure

The two documents describe different problems, and the overlap is smaller than
the shared team account suggests.

| | microduck-app | reachy-mini-desktop-app |
|---|---|---|
| what is signed | an iOS app for the App Store | macOS and Windows desktop builds |
| certificate | Apple **Distribution** | Apple **Developer ID Application** |
| Apple's check | App Store review | notarization |
| profile | required, and tied to the certificate | none — desktop signing has no such thing |
| updater key | none | `TAURI_SIGNING_KEY`, and rotating it strands existing users |
| API key role | **App Manager**, to upload builds | **Developer**, which is enough to notarize |

Two names are identical and mean the same thing in both repos:
`APPLE_API_KEY` (the Key ID) and `APPLE_API_ISSUER`.

One is gratuitously different: the key file is `APPLE_API_KEY_P8` here and
`APPLE_API_KEY_CONTENT` there. Nothing forces that — unlike the `IOS_*` names,
which Tauri chooses — so it is worth aligning the next time either is touched,
since it is the same person rotating both.

The desktop procedure's warning about the updater key has no equivalent here
and should not be transplanted: rotating anything in this file affects the
next build and no build already installed.
