# BitChord webOS native service plan

This is the phased plan for [#14](https://github.com/mohammedmukhlis-cell/bitchord-webOS/issues/14). A bundled webOS JavaScript service is feasible, but it is **not** implemented in this pass. The current TV-box companion proxy still ships, and the security/proxy fixes in the companion PRs still apply.

The TV has not been used for a packaged-service probe in this work. Do not treat any “no box” claim as proven until the gates below pass on hardware.

## Why this is not a one-pass migration

- LG JS services are request/response, start on demand, and normally exit after about five seconds idle. The current always-on HTTP server in `proxy/server.mjs` cannot be copied onto the TV unchanged.
- The inspected TV runtime is Node.js v12.21.0. The current proxy uses optional chaining and `node:dns/promises`, which that runtime rejected.
- Luna messages are suitable for small JSON bridge calls. They are not a proven transport for Range audio/video bodies.
- Sign-in still depends on a YouTube Music cookie session. A Google device-code flow is not verified for the InnerTube operations this app uses.
- Media playback, seeking, CORS/MSE, and `--max-activated-media-players=1` must be measured on the TV before the companion can be removed.

Keep the companion proxy as an optional fallback until those gates pass.

## Call matrix

| Call / site | Feature | Auth / data | Current webOS handler | Direct from TV page? | On-TV service? | First native release |
| --- | --- | --- | --- | --- | --- | --- |
| `ping` | Companion detection | none | `proxy/server.mjs` `/bridge` | no | yes | required |
| `yt.fetch` | InnerTube browse/search/player | optional Google cookies | `/bridge` `yt.fetch` | no, `file://` CORS | yes, small JSON | required |
| `yt.authState` / `yt.setConnected` / `yt.selectChannel` | Sign-in state | stored cookie | `/bridge` | no | yes | required |
| `/auth` cookie paste | Sign-in | SAPISID cookie | proxy HTML + file | no | service-owned storage | required until a supported flow exists |
| `yt.stats` via `yt.fetch` GET | History reporting | signed-in cookies | needs `yt.stats` capability | no | yes | required if signed-in |
| `lyrics.fetch` / `lyrics.permissions` / `lyrics.requestPermissions` | Lyrics hosts without CORS | none | `/bridge` | some hosts yes | yes | required |
| `/proxy` Range streams | Addon media, some artwork | bearer token | `/proxy` | maybe, needs TV CORS/MSE test | local Range relay only after measurement | keep companion until proven |
| YouTube audio/video googlevideo URLs | Playback | PO tokens | page / Shaka; video path may proxy | needs TV test | do not send media as base64 Luna payloads | keep current path until gate 6 |
| `addon.fetch` / `addon.checkAuth` / `addon.loadSources` / `addon.saveSources` | Addons | addon tokens | **not implemented** by current proxy; webOS uses `/proxy` for addon HTTP | `/proxy` today | possible later | hide or keep companion |
| `spotify.*` | Spotify library/canvas | Spotify cookies | **not implemented** | no | no, unless redesigned | hide on webOS |
| `discord.*` | Discord presence | Discord session | **not implemented** | no | no | hide on webOS |
| Image/artwork HTTPS | Covers | none | usually direct | often yes | optional | keep current |

Authenticated requests must attach cookies and `SAPISIDHASH` only to YouTube/Google API origins. That rule applies to the companion now and to any future service.

## Phases and exit gates

### 0. Inventory and baseline
Record package size, cold start, memory, and a known-good audio play/seek run on the TV. Confirm the first native release feature set: YouTube Music browse/play, lyrics, sign-in. Spotify, Discord, and add-ons stay hidden or companion-only until mapped.

### 1. Secure the companion first
Land cookie-host restriction, DNS pinning, private-address normalization, stream abort cleanup, timeouts, and response caps on `proxy/server.mjs`. Do this even if a later service replaces the box.

### 2. Bridge and release checks
CI must run `pnpm build:webos`. Bridge errors use the normal envelope. `yt.stats` is advertised only when implemented. IPK versions increase. `webosPolyfills.ts` survives upstream sync.

### 3. Chromium 87 and missing APIs
Finish CSS downgrades, `AbortSignal.timeout`, clipboard/SHA-256 fallbacks, and TV-safe layout/remote work. These are independent of the service.

### 4. Probe package, not the shipping app
Build a separate probe app ID and a Node-12-compatible JS service. Confirm registration, Luna round-trip, idle exit, outbound HTTPS to each required host, and memory. Do not overwrite the installed BitChord app.

### 5. Media transport experiment
On the real TV, test direct googlevideo playback, Range seeking, and long tracks. If direct playback fails, prototype an on-demand local HTTP Range relay. Do not keep an undocumented always-on listener. If neither path is stable, keep the companion for media.

### 6. Incremental migration
Move small `/bridge` JSON calls to Luna first. Keep request IDs, timeouts, capabilities, and structured errors. Add media transport only after gate 5. Remove proxy URL/token settings only after the supported feature matrix works with the box offline.

## Groundwork that is safe now

- Keep hardening the companion proxy.
- Keep Chromium 87, remote, and TV UI fixes on the current architecture.
- Hide Spotify, Discord, Downloads, and other desktop-only surfaces on webOS.
- Do not store Google cookies in page `localStorage`.
- Do not claim the app is lighter or box-free until TV measurements exist.

## Owner decisions still needed

- Whether add-ons stay in the first native release or remain companion-only.
- Whether Listen Together stays enabled on TV once SHA-256 works without `crypto.subtle`.
- Cookie paste versus a later officially supported YouTube Music sign-in flow.
- Whether a local Range relay is acceptable if direct media playback fails on the TV.
