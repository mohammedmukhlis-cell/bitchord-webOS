# BitChord webOS

Build from the repository root:

```bash
pnpm install
pnpm build:webos
WEBOS_BUILD_NUMBER=1 pnpm pack:ipk
```

`pack:ipk` stamps `appinfo.json` with `WEBOS_VERSION` or `1.0.$WEBOS_BUILD_NUMBER` so each package can replace the previous install.

The app uses a separate `HashRouter` and loads all assets relative to `index.html`.
Configure the proxy server in the webOS Settings page. A proxy is required for addon API and media requests because `file://` webOS origins cannot use normal CORS.

The LG TV can be sideloaded with:

```bash
ares-package --no-minify dist-webos -o release-webos
scp release-webos/com.bitchord.webos_*_all.ipk root@<TV_IP>:/tmp/
```
