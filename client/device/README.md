# Tests on a real iPhone

`bin/device` runs the tests of the app in Safari on an iPhone that is connected to this Mac. The tests use a test
server on the Mac. You do not install software on the phone. `bin/device` also works on iOS versions that the WebDriver
of Safari on this Mac cannot control at this time. It uses Web Inspector through USB (`ios_webkit_debug_proxy`) as an
alternative to WebDriver.

```sh
bin/device tests              # the Node tests (unit and engine), in the phone's Safari
bin/device tests money,wire   # some files; a third argument filters test names
bin/device browser            # the browser tests, with the phone as the first person
bin/device check argon        # Argon2id's time and memory ceiling on the phone
```

## One time, on the Mac

- Run `brew install mkcert ios-webkit-debug-proxy`.
- The first run of `bin/device` makes a certificate for the `.local` name of this Mac. A local authority signs the
  certificate. Then the run stops.

## One time, on the iPhone

1. In Settings → Apps → Safari → Advanced, set **Web Inspector** to on.
2. Send `$(mkcert -CAROOT)/rootCA.pem` to the phone with AirDrop. Install it (Settings → General → VPN & Device
   Management). Then set full trust for it (Settings → General → About → Certificate Trust Settings).
3. Connect the phone to the same Wi-Fi network as the Mac. Set Auto-Lock to off while the tests run. Keep Safari in
   front.

## If the app waits at its logo

Safari can keep a page from an earlier build, and this page can continue to hold the lock of the app. Close the
ironbank tabs in Safari. As an alternative, use a new port. A new port is a new origin, with no kept data:
`IRONBANK_DEVICE_PORT=8444 bin/device browser`.

## How it works

- **The server** is the end-to-end server (the server of `bin/e2e`). It is on port 8443, behind `device/proxy.mjs`.
  The proxy ends HTTPS, as the reverse proxy does in production. The app must have a secure context, and the phone
  cannot get to `localhost` on the Mac.
- **The Node tests** (`device/build.ts`) go into a bundle for Safari. The build gives them code (`device/shims/`) that
  replaces `node:test`, `node:assert/strict` and the small number of files that the tests read. The engine, its
  SQLite, its crypto and its storage run on the phone.
  - In the engine tests, each device keeps its cookies apart from the cookies of the other devices. The `fetch` of a
    browser cannot do this. Thus, the requests of these devices go through `/__relay` on the proxy, with their cookie
    jar. No other part of these tests changes.
- **The browser tests** (`device/pw/`) are the same files as `e2e/`. The copies import from `device/pw/fixtures.ts`.
  The first profile of a test is Safari on the phone, and the data of this profile is removed first. All other
  profiles are Playwright's WebKit on the Mac, as the other person. Locators, actions and `expect` work in the page
  (`device/pw/inject.js`).
  - For "offline", the proxy does not accept the connections of the phone. For a route, the proxy holds a request
    back. Thus, the phone runs the two tests that skip in browsers other than Chromium only because of the tools of
    Playwright.
  - The harness takes each download from the page when the app gives the file to the browser. It does not use the
    download sheet of iOS.
  - Scripts in the page make the taps and the text input. The taps are not touches on the screen. The text input goes
    through `insertText` of WebKit. Thus, the input events are real. If the app has no handler for a key, the script
    does the default actions of the browser for that key.
  - Some tests also skip on the phone, as they do on Playwright's WebKit: passkeys (they must have Face ID) and push
    (it must have the app on the Home Screen).
