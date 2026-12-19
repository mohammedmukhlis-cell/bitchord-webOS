<div align="center">

<br/>
<br/>

<img src="Logo.png" alt="BitChord app icon" width="200" />

# BitChord for LG webOS

### A remote-friendly YouTube Music player for LG webOS TVs

**Maintained by Mukhlis** · Based on the work of **[Kushagra Singh](https://github.com/kushagrasinghx)** and **[TeamBitChord](https://github.com/TeamBitChord/BitChord-PC)**

<br/>

[![Latest release](https://img.shields.io/github/v/release/mohammedmukhlis-cell/bitchord-webOS?style=for-the-badge&labelColor=0d1117)](https://github.com/mohammedmukhlis-cell/bitchord-webOS/releases)
[![License](https://img.shields.io/github/license/mohammedmukhlis-cell/bitchord-webOS?style=for-the-badge&labelColor=0d1117)](https://github.com/mohammedmukhlis-cell/bitchord-webOS/blob/main/LICENSE)
[![Downloads](https://img.shields.io/github/downloads/mohammedmukhlis-cell/bitchord-webOS/total?style=for-the-badge&labelColor=0d1117)](https://github.com/mohammedmukhlis-cell/bitchord-webOS/releases)

[![Upstream: TeamBitChord/BitChord-PC](https://img.shields.io/badge/upstream-TeamBitChord%2FBitChord--PC-59636e?style=for-the-badge)](https://github.com/TeamBitChord/BitChord-PC)
[![Local base: BitChord-Local](https://img.shields.io/badge/local%20base-mohammedmukhlis--cell%2FBitChord--Local-59636e?style=for-the-badge)](https://github.com/mohammedmukhlis-cell/BitChord-Local)

<br/>

[**Features**](#features) · [**Install**](#install-on-an-lg-webos-tv) · [**Build**](#build-from-source) · [**Credits**](#credits) · [**License**](#license)

</div>

> [!IMPORTANT]
> BitChord is an independent community project, not affiliated with or endorsed by YouTube, Google, or LG. Use it at your own discretion.

---

## Features

- Search, browse, and play music from YouTube Music.
- LG Magic Remote pointer and D-pad navigation, including Back and media keys.
- Settings for a LAN/VPN proxy URL and bearer token.
- Addon and lyrics requests routed through the configured proxy.
- A webOS-targeted build with relative assets and lightweight TV styling.

The TV app uses anonymous YouTube Music requests. Account sign-in and private account features that require a browser session are not available in the webOS app.

## Install on an LG webOS TV

### 1. Start the LAN proxy

Run the proxy on a computer or server reachable by the TV. Node.js 22 or Docker can run it. With Node:

```bash
cd bitchord-webOS
PROXY_BEARER_TOKEN='replace-with-a-long-random-token' \
PROXY_ALLOWED_HOSTS='youtube.com,googlevideo.com,googleapis.com,googleusercontent.com,ggpht.com,ytimg.com,kugou.com,genius.com,apple.com,boidu.dev,lrclib.net' \
node proxy/server.mjs
```

By default the proxy requires a bearer token, restricts upstream hostnames, and blocks private-address targets. Keep it on your LAN or private VPN; do not expose it directly to the public internet.

### 2. Install the IPK

Download `com.bitchord.webos_1.0.0_all.ipk` from the [latest release](https://github.com/mohammedmukhlis-cell/bitchord-webOS/releases), or build it from source.

**With webOS CLI:** enable Developer Mode on the TV, configure its device connection with `ares-setup-device`, then install and launch:

```bash
ares-install --device <tv-device-name> release-webos/com.bitchord.webos_1.0.0_all.ipk
ares-launch --device <tv-device-name> com.bitchord.webos
```

**With Homebrew Channel:** use its local IPK/package installation option if available in your installed build, then select the downloaded IPK. Otherwise, install with the webOS CLI above.

### 3. Configure the proxy in the app

Open BitChord **Settings** on the TV and enter:

- **Proxy / Server URL:** `http://<LAN-server-IP>:8787` (for example, `http://192.168.1.20:8787`)
- **Bearer Token:** the same value as `PROXY_BEARER_TOKEN`

Save the settings. Keep the proxy running while using the app.

## Build from source

Requirements: Node.js 22, pnpm 12, and the webOS CLI (`npm install -g @webos-tools/cli`).

```bash
pnpm install
pnpm build:webos
ares-package --no-minify app/dist-webos -o release-webos
```

The package is written to `release-webos/com.bitchord.webos_1.0.0_all.ipk`.

## Credits

This webOS adaptation is maintained by **[Mukhlis](https://github.com/mohammedmukhlis-cell)**. It builds on the original BitChord PC application by **[Kushagra Singh](https://github.com/kushagrasinghx)** and **[TeamBitChord](https://github.com/TeamBitChord/BitChord-PC)**. The local base repository is [BitChord-Local](https://github.com/mohammedmukhlis-cell/BitChord-Local).

## Disclaimer

BitChord is an independent third-party player. It does not host or distribute music. Users are responsible for complying with applicable laws and third-party terms of service.

## License

This project is licensed under the **GNU General Public License v3.0 (GPLv3)**. See [LICENSE](LICENSE).
