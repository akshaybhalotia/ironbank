# Tests on a real iPhone

`bin/device` runs the app's tests in Safari on an iPhone plugged into this Mac, against a test server on the Mac.
Nothing is installed on the phone, and it works on iOS releases that Safari's own WebDriver on this Mac can no longer
drive: it uses Web Inspector over USB instead (`ios_webkit_debug_proxy`).

```sh
bin/device tests              # the Node tests (unit and engine), in the phone's Safari
bin/device tests money,wire   # some files; a third argument filters test names
bin/device browser            # the browser tests, with the phone as the first person
bin/device check argon        # Argon2id's time and memory ceiling on the phone
```

## Once, on the Mac

- `brew install mkcert ios-webkit-debug-proxy`
- The first `bin/device` makes a certificate for this Mac's `.local` name, signed by a local authority, and stops.

## Once, on the iPhone

1. Settings → Apps → Safari → Advanced: **Web Inspector** on.
2. AirDrop `$(mkcert -CAROOT)/rootCA.pem` to the phone, install it (Settings → General → VPN & Device Management),
   then turn on full trust for it (Settings → General → About → Certificate Trust Settings).
3. Same Wi-Fi as the Mac; Auto-Lock off while tests run; Safari in front.

## If the app waits at its logo

A page Safari kept from an older build can still hold the app's lock. Close Safari's ironbank tabs, or use a new port,
which is a new origin with nothing kept: `IRONBANK_DEVICE_PORT=8444 bin/device browser`.

## How it works

- **The server** is the end-to-end one (`bin/e2e`'s), on port 8443 behind `device/proxy.mjs`, which ends HTTPS as the
  production reverse proxy does. The app needs a secure context, and the phone can't reach the Mac's `localhost`.
- **The Node tests** (`device/build.ts`) are bundled for Safari, with stand-ins for `node:test`, `node:assert/strict`
  and the few files they read (`device/shims/`). The engine, its SQLite, crypto and storage run on the phone. The
  engine tests' devices each keep their own cookies, which a browser's `fetch` can't, so their requests go through the
  proxy's `/__relay` with their cookie jar; nothing else about them changes.
- **The browser tests** (`device/pw/`) are the same files as `e2e/`, copied with their imports pointed at
  `device/pw/fixtures.ts`. A test's first profile is the phone's Safari, emptied first; any other is Playwright's WebKit
  on the Mac, as the other person. Locators, actions and `expect` work in the page (`device/pw/inject.js`).
  - Offline is the proxy refusing the phone's connections; a route is the proxy holding a request back. So the two
    tests skipped outside Chromium only for Playwright's own tools run on the phone.
  - Downloads are taken from the page when the app hands the file over, instead of iOS's download sheet.
  - Taps and typing are scripted in the page, not touches on the screen. Typing goes through WebKit's
    `insertText`, so input events are real; the browser's own default actions for keys are emulated where the app
    doesn't handle the key.
  - Still skipped, as on Playwright's WebKit: passkeys (they need Face ID) and push (it needs the app on the Home
    Screen).
