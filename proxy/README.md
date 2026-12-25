# BitChord webOS proxy

Run on the LAN or a private VPN:

```bash
PROXY_BEARER_TOKEN='replace-me' \
PROXY_ALLOWED_HOSTS='youtube.com,music.youtube.com,googlevideo.com,googleapis.com' \
docker build -t bitchord-webos-proxy .
docker run --rm -p 8787:8787 \
  -e PROXY_BEARER_TOKEN \
  -e PROXY_ALLOWED_HOSTS bitchord-webos-proxy
```

The proxy forwards `GET /proxy?url=<encoded-url>` with `Authorization: Bearer <token>`, including `Range` requests. Query-string tokens are rejected. Without `PROXY_BEARER_TOKEN`, authentication is disabled. Allowed hosts are comma-separated suffixes; set `PROXY_ALLOWED_HOSTS=*` to allow every HTTPS host.

Authenticated `yt.fetch` calls attach the stored Google cookie and `SAPISIDHASH` only for YouTube and Google API hosts. Lyrics and other allowlisted hosts never receive those credentials. Bridge validation errors use the same `{ ok: false, error }` envelope as the rest of the companion protocol. Buffered API responses are size-capped and timed out; media `/proxy` streams are destroyed when the TV client disconnects.
