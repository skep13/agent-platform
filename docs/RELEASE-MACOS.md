# A signed, notarised macOS build

A Mac only opens a downloaded app without warnings if it is signed with an Apple
**Developer ID** and **notarised** by Apple. Both need the owner's Apple Developer account,
so the steps marked **Owner** are done by the owner, by hand. Nothing in this repository
holds or asks for Apple credentials; they live only in the repository's GitHub secrets.

The workflow is `.github/workflows/desktop-release.yml`. It builds Oriel.app with its own
core ([DESKTOP.md](DESKTOP.md)) for Apple silicon and Intel, signs it with the hardened
runtime, notarises and staples it, checks it with `codesign`, `stapler` and `spctl`, starts
the bundled core once, and uploads one disk image per architecture. Without the secrets it
still builds, signed ad hoc, and names the artifact `…-adhoc` so it is never mistaken for a
release.

Everything the build brings in is fixed in that file: each action at a commit, and the Node.js
that goes in the app at a version and checksum. To move to a newer Node.js, change
`NODE_VERSION` and the two `node_sha256` values (from
`https://nodejs.org/dist/v<version>/SHASUMS256.txt`) together. The app is compiled first,
without the secrets (`build:release:app`); only the step that signs and notarises
(`build:release:bundle`) has them. The disk image is made last, from the checked app, by
`scripts/make-dmg.mjs` (`build:release:dmg`). The image itself isn't signed: Gatekeeper checks
the app inside it, which carries its own signature and notarisation ticket.

## One-time setup

1. **Owner:** join the [Apple Developer Program](https://developer.apple.com/programs/)
   (paid, yearly) with the account that should appear as the app's developer.
2. **Owner:** make a **Developer ID Application** certificate. In Xcode: Settings →
   Accounts → your team → Manage Certificates → + → Developer ID Application. Or at
   developer.apple.com → Certificates → + → Developer ID Application, with a signing
   request from Keychain Access.
3. **Owner:** export it with its private key from Keychain Access (My Certificates →
   right-click → Export) as a `.p12` with a strong password. Then turn it into one line of
   base64:

   ```bash
   base64 -i DeveloperID.p12 | tr -d '\n' > DeveloperID.p12.txt
   ```

4. **Owner:** find the signing identity, the full name in quotes from:

   ```bash
   security find-identity -v -p codesigning
   ```

   It looks like `Developer ID Application: Your Name (TEAMID1234)`.
5. **Owner:** make an App Store Connect API key for notarisation: App Store Connect →
   Users and Access → Integrations → App Store Connect API → Team Keys → +, with the
   **Developer** role. Note the **Key ID** and the **Issuer ID**, and download the `.p8`
   file (Apple lets you download it once).
6. **Owner:** add these as repository secrets (GitHub → the repository → Settings → Secrets
   and variables → Actions → New repository secret):

   | Secret | Value |
   |---|---|
   | `APPLE_CERTIFICATE` | the contents of `DeveloperID.p12.txt` |
   | `APPLE_CERTIFICATE_PASSWORD` | the `.p12` password |
   | `APPLE_SIGNING_IDENTITY` | the identity from step 4 |
   | `APPLE_API_KEY` | the Key ID from step 5 |
   | `APPLE_API_ISSUER` | the Issuer ID from step 5 |
   | `APPLE_API_KEY_P8` | the whole contents of the `.p8` file |

   Then delete the `.p12`, its text copy and the `.p8` from your disk, or keep them only in
   a password manager.

## Making a release

1. Set the version in `apps/desktop/src-tauri/tauri.conf.json` (`version`) and commit it.
2. Push a tag: `git tag oriel-v0.1.0 && git push origin oriel-v0.1.0`. Or run the workflow
   by hand from the Actions tab (that uploads the disk images but makes no release).
3. The workflow makes a **draft** release with both disk images. **Owner:** download one,
   open it on a Mac that never had a development build, drag Oriel to Applications and open
   it: there should be no warning beyond the usual "downloaded from the Internet" question.
   Then publish the draft.

A tag only makes a release from Developer ID builds; with the secrets missing, that job
fails on purpose.

## Building and signing on your own Mac

The same build runs locally. Tauri signs when `APPLE_SIGNING_IDENTITY` is set and the
certificate is in your login keychain, and notarises when the three `APPLE_API_*`
variables are set (`APPLE_API_KEY_PATH` is the path of the `.p8`):

```bash
npm ci && npm run build
APPLE_SIGNING_IDENTITY="Developer ID Application: …" \
APPLE_API_KEY=… APPLE_API_ISSUER=… APPLE_API_KEY_PATH=~/private/AuthKey_….p8 \
  npm -w @agent-platform/desktop run build:release
```

`APPLE_SIGNING_IDENTITY=-` signs ad hoc, which needs no account and is enough to check
that the core starts under the hardened runtime.

## What is signed, and why the core needs two entitlements

The bundle's executables are the app itself and `Contents/MacOS/node`, the Node.js runtime
the core runs on; the core is JavaScript in `Contents/Resources/core` and has no native
modules. Both executables are signed with the hardened runtime that notarisation
requires, and with `src-tauri/Entitlements.plist`: `allow-jit` and
`allow-unsigned-executable-memory`, because Node's JavaScript engine compiles code while it
runs. Without them the core would crash on start in a notarised build.

Tried on 2026-12-19: an ad hoc signed build with the hardened runtime passed
`codesign --verify --deep --strict`, carried both entitlements on `node`, started its core
and stopped it on quit. A Developer ID build and notarisation need the owner's account and
have not been run yet.
