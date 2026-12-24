# Phone app for Android and iPhone

`apps/mobile` is the native app: a Tauri 2 shell around the core's own phone web app
([PHONE.md](PHONE.md)), so approvals, ask, tasks, runs and watchers are the same pages. The app
adds pairing, a safe place for the phone's token, notifications, share links and a sign-out that
wipes everything. The Android app builds, but it has not run on a phone yet; see
[Tested and not tested](#tested-and-not-tested).

## Pairing a phone

1. Give the core an address the phone can reach and list it in `server.allowedHosts`
   ([REMOTE.md](REMOTE.md)). The core offers only addresses from that list, and needs
   `server.auth` `"token"`.
2. On the computer run `annex phone`, or open **Phone app** under "Reach it from" in the web app.
   Both show a code to scan and the same address and code to type.
3. In the app, tap **Scan the code**, or type the address and the code.

The code is 10 letters and digits, works once and ends after 5 minutes. Making another one, ten
wrong tries or a restart of the core ends it too. It is worth a named token, so do not share a
picture of it. Only the owner token can make one.

The phone gets a [named token](API.md#tokens) called `phone` (or `phone-2`, or the name you give:
`annex phone my-phone`), never the owner token. End it from the computer at any time with
`annex token revoke phone` or in the same panel of the web app.

What a named token may not do holds in the app as well: it cannot answer a question about
publishing, and Runs and Watchers only say that they are for the owner token. In
[projects](API.md#projects) the phone sees what it made or was granted.

## Which addresses work

- **https** to any name or address, with a certificate the phone already trusts. A self-signed
  certificate is refused, and there is no way to accept one.
- **http** only to a private address written in numbers (`10.x`, `172.16` to `172.31`, `192.168.x`,
  `100.64` to `100.127`, which includes Tailscale, and IPv6 `fc00::/7`), and only after you say yes
  to a warning. Names such as `annex.local` need https, because a name can be made to point
  somewhere else.

Over http, anyone on the same network can read and change what the phone sends, the token
included. Before the app sends the token over http, the core has to prove that it knows it
(`GET /api/core-proof`), so another machine that took over the address is not simply handed it.
Someone who sits between the two can still pass the proof along: prefer https.

That proof includes the address and port the connection arrived at. A core behind a port mapping,
such as Docker's, sees another address, so **http to a core in Docker is refused**; use https there.

## What the app keeps, and signing out

The address, the token, its name and the notification choice are one entry:

- **Android:** a file encrypted with a key made in the Android Keystore, which cannot be taken out
  of it. The file is in the folder that is never backed up, and the app takes no part in
  backups or phone-to-phone transfer.
- **iPhone:** a Keychain item for this device only, readable while the phone is unlocked. iOS keeps
  Keychain items when an app is deleted, so sign out before you delete the app.

**Sign out** removes that entry first, then wipes the web view's cookies, storage and cache and the
notifications on show, and then ends the token on the core. Each step runs even when another one
fails. When something could not be wiped, the app's first page says so and offers to wipe again.

The token may still be valid when the core did not confirm that it has ended: the core was away, or the kept
entry could not be read, so the app did not know which core to ask. The first page then says so until you tap
**Go on**, also after another wipe and after the app was closed. For that the app keeps a short note without the
address or the token. End the token on the computer, in the list under **Phone app** or with `annex token revoke`.

At each start the app checks the token with the core, opens the core's page and signs in with it.
The page trades the token for its usual session cookie and drops it from the address.

## What the page may ask of the phone

A page of the paired core can call six functions, and nothing else of the phone:

| Function | What it does |
|---|---|
| `sign_out` | The sign-out above |
| `sign_in_again` | Signs in again after the core restarted and forgot its sessions |
| `open_share_link` | Opens a share link in the phone's browser. Only `/api/shared/` links |
| `notifications_on`, `set_notifications` | Reads and changes the notification choice |
| `notify_task` | Shows one of three fixed texts |

They are open only to the paired address, and each call checks again that the window shows that
address at `/`, so a shared page or a preview from the same core cannot use them. A frame inside the
page, such as a preview in the desktop view, cannot either: each call has to carry a key that the app
makes anew each time the page at the top loads, and gives only to that page. The key of an earlier load is refused.
After you sign out, going back cannot open the core's page again.

No page gets the camera, the microphone, the location or the screen: the app refuses every such
request without asking you. Only the app's own scanner, on its first page, uses the camera. One way
is left on Android: when you tap a file field that a page marks with `capture`, the web view may ask you for the
camera and open the phone's camera app. The page gets only the picture you take and confirm there. The core's own
pages have no such field; a preview could.

Pairing belongs to the first page too. Links to other sites open in the
phone's browser. No other app can start a pairing: the app registers no link of its own.

In the app, the core's page loads nothing over plain http except from the core itself, so a picture in an
answer that points to an `http` address stays empty. Previews and shared pages follow
[their own rules](API.md#previews), and take from elsewhere only what comes over https, if anything.

## Notifications

Off until you turn them on in the app. They say only "Approval requested", "Task finished" or "Task
failed", and come **only while the app is still running**, open or shortly after you leave it. Phones
stop apps in the background, so do not count on them for an urgent approval. Tapping one opens the app,
not the task.

For notifications that always arrive, use the web app from the home screen
([PHONE.md](PHONE.md#notifications)). Real push in this app needs an Apple push key and a Google
Firebase project, which are the owner's accounts, and a sender in the core. Neither exists yet.

## Building for Android

It needs Java 21, the Android SDK (`platforms;android-36`, `build-tools;36.0.0`), Rust 1.92 or newer, and
the parts below.

```bash
npm ci
npm -w @agent-platform/mobile run android:debug
```

When something is missing the script names it and stops; it installs nothing itself, but Gradle downloads
its own parts on the first build. The APK is for 64-bit ARM phones, Android 8 or newer. It is signed with a
debug key made for that build and thrown away, so a new build does not install over an older one: remove
the old app first.

A release APK, minified and **not signed**, so no phone installs it as it is, and after any build the tests of
the Android code that need no phone:

```bash
npm -w @agent-platform/mobile run android:release
npm -w @agent-platform/mobile run android:test
```

Build through these scripts, not with `tauri` itself: they give the folders of your computer other names in the
app (`/home`, `/annex`, `/cargo`), and fail when the finished file still names your home folder, the
repository or the folders of Rust.

| Build | File, under `apps/mobile/src-tauri/gen/android/app/build/outputs/apk/universal/` | Size |
|---|---|---|
| Debug | `debug/app-universal-debug.apk` | 170 MB, almost all of it debug information |
| Release | `release/app-universal-release-unsigned.apk` | 18 MB |

To see what is in an APK, use the SDK's own tools:

```bash
"$ANDROID_HOME/build-tools/36.0.0/aapt2" dump badging <file>.apk
"$ANDROID_HOME/build-tools/36.0.0/aapt2" dump xmltree <file>.apk --file AndroidManifest.xml
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs <file>.apk
"$ANDROID_HOME/cmdline-tools/latest/bin/apkanalyzer" dex packages --defined-only <file>.apk
```

Behind a proxy, give it to cargo as `https_proxy`, and to Gradle in `JAVA_TOOL_OPTIONS` as
`-Dhttps.proxyHost=<host> -Dhttps.proxyPort=<port>`, and the same two with `http`.

| Part | Download |
|---|---|
| Android NDK r28c: `sdkmanager "ndk;28.2.13676358"` | 689 MB |
| Rust for `aarch64-linux-android`: `rustup target add aarch64-linux-android` | 26 MB (1.85.1) |
| A Rust toolchain from rustup, when Rust came from a Linux distribution, whose compiler does not accept that target | 107 MB (1.85.1) |
| Gradle 9.9.2, fetched by the wrapper | 129 MB |
| The Android Gradle plugin, Kotlin and AndroidX, fetched by Gradle | 428 MB for both builds, counted on disk |

The first four add up to about 950 MB (sizes from the download servers on 2026-12-23), and take more on disk. The two
builds together leave about 5 GB of build folders under `src-tauri`.

## Building for iPhone

On a Mac with Xcode:

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
npm ci
npm -w @agent-platform/mobile run tauri -- ios init
cp apps/mobile/src-tauri/icons/ios/*.png apps/mobile/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/
npm -w @agent-platform/mobile run ios:simulator
```

The Xcode project is made by Tauri and is not in the repository. What is ours is in
`src-tauri/tauri.conf.json`, `src-tauri/Info.ios.plist` (why the app wants the camera and the local
network) and `src-tauri/icons/ios`.

`.github/workflows/mobile.yml` does both builds, without any secret: an Android debug APK, and on
macOS an unsigned build for the simulator. An unsigned build cannot be installed on an iPhone.

## Publishing

These steps need the owner's accounts and are done by the owner. No account, key or signing setup is
in the repository. Fees and store rules change; check them when you get there.

**First, for both stores**

1. **Owner:** settle the name (`productName`, now `Oriel`) and the app's id (`identifier`, now
   `com.skep13.annex.phone`) in `src-tauri/tauri.conf.json`. The id cannot change after the first
   upload. Changing it means running `tauri android init` again and carrying over the edits
   in `gen/android`.
2. **Owner:** write a privacy policy page. The app sends data only to the core its user paired. Its scanner works
   on the phone: on Android with CameraX and [ZXing](https://github.com/zxing/zxing) (both Apache 2.0), without a
   Google service, on an iPhone with the system's own.
3. **Owner:** set up a core the reviewers can pair with, with nothing private on it, and put the steps in the
   review notes. A pairing code lasts 5 minutes, so they need a way to get a fresh one. Without a core
   the app shows only its pairing page, and a store may refuse an app that is mostly a web page.
4. Raise `version` in `tauri.conf.json` for every upload.

**Google Play**

1. **Owner:** open a [Play Console](https://play.google.com/console) account (one fee). New personal accounts have to
   run a closed test before they can publish.
2. **Owner:** make an upload key and keep it, with its password, outside the repository:
   `keytool -genkeypair -v -keystore upload.jks -keyalg RSA -keysize 4096 -validity 10000 -alias upload`.
3. Build with `npm -w @agent-platform/mobile run android:bundle`, using NDK r28 or newer, and sign the
   bundle with `jarsigner -keystore upload.jks <file>.aab upload`.
4. **Owner:** create the app, accept Play App Signing, fill in the listing, the data safety form and the
   content rating, and upload to the internal test track first.

**TestFlight and the App Store**

1. **Owner:** join the [Apple Developer Program](https://developer.apple.com/programs/) (yearly fee), register the app id and create the
   app in App Store Connect.
2. **Owner:** in Xcode (`npm -w @agent-platform/mobile run tauri -- ios build --open`) choose your team under Signing.
3. **Owner:** build with `npm -w @agent-platform/mobile run tauri -- ios build --export-method app-store-connect` and
   upload the `.ipa` with Transporter.
4. **Owner:** answer the export question about encryption. The app uses HTTPS (with its own TLS library) and
   the Keychain, and no encryption of its own design.
5. **Owner:** fill in the privacy answers, add testers in TestFlight, and submit for review when it holds up.

## Tested and not tested

Tested: the pairing codes, routes and QR code; the address rules, which the core and the app check against the same
list; pairing, the http proof, sign-out and the kept entry against a stand-in core; the page's side
of the app, its first page among them; and the lists of permissions. The app's own commands are tested without a
window: which page may call them and with which key, and that signing out wipes, warns and closes the way back.

The Android code that needs no phone is tested on the computer. The scanner's reader reads the codes that the pairing page
draws, in pictures made by the test: at normal and small size, turned, and with noise. The encryption of the kept
entry and the order of the wipe run with a stand-in for the phone's key store and web view.

The same app was also built for Linux and driven against a real core
on a private address: pairing, what the core's page may and may not call, a new key at each load, a picture over plain
http, share links, a revoked token, a restarted core, signing out and going back. That build keeps the token in memory
only and has no scanner; it is for trying, not for use.

Built on Linux on 2026-12-23, and read with the SDK's own tools: the debug and the release APK for Android.

- They ask for the network and its state, the camera and notifications. The debug one also asks for the local network, for Tauri's development server.
- Only the app's own screen is open to other apps. The one other exported part, AndroidX's profile installer, answers only to `adb`.
- No service of Google's is in them, and neither names a folder of the computer that built it.
- Backups are off, http is allowed (the app itself refuses it except as [above](#which-addresses-work)), and the oldest Android is 8.
- A camera is not required. The minified build still has every function that the Rust side calls by name, the ones of the wipe among them.

Not tested: the app on a phone or an emulator, so nothing of it has run on Android: the wipe, the scanner with a
real camera, the Keystore, notifications, the refusal of the camera, and the way back. Nor any build for iPhone, the CI jobs, the Keychain code, a page over http
inside the iPhone app, and both stores.
