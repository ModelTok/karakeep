# Karakeep deploy — self-hosted, Cloudflare Tunnel, local Ollama

Turnkey deployment of this Karakeep fork onto an **always-on Linux host** (e.g. a mini PC),
published at **https://karakeep.modeltok.com** via Cloudflare Tunnel, with **all AI inference
running locally through a bundled Ollama** (no OpenAI key required).

## What's in here
| File | Purpose |
|---|---|
| `docker-compose.yml` | The full stack: `web` + `meilisearch` + `chrome` + `ollama` + `whisper-asr` + `cloudflared` |
| `.env.example` | Template for secrets/config — copy to `.env` (real `.env` is gitignored) |
| `pull-models.sh` | Pulls the Ollama models after first boot |

State persists in Docker named volumes (`data`, `meilisearch`, `ollama`, `whisper-cache`)
regardless of where this repo is checked out.

`web` is **built from this checkout** (`docker/Dockerfile`, `target: aio`), not pulled from
the upstream `ghcr.io/karakeep-app/karakeep` image — this fork carries a custom video-transcription
worker that isn't in upstream. Run `docker compose build web` after pulling new source changes.

## Architecture
```
  mini PC (this host)
  ┌───────────────────────────────────────────────────────────┐   Cloudflare edge      You
  │ web ─ meilisearch ─ chrome ─ ollama (local) ─ whisper-asr  │──► cloudflared tunnel ─► karakeep.modeltok.com
  │            └────────────── cloudflared ──────────────────┼─►   (auto CNAME + TLS,   (+ optional
  └───────────────────────────────────────────────────────────┘   no open ports)        Cloudflare Access)
```

## Prerequisites
- Docker Engine + Compose plugin:
  ```bash
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "$USER"   # then log out/in
  ```
- A Cloudflare account with the `modeltok.com` zone (already in use).
- ~5–10 GB free disk for the Ollama models. CPU-only works; NVIDIA GPU optional (see compose).

## Deploy

### 1. Create the Cloudflare Tunnel  *(CLI, one-time — no dashboard needed)*
```bash
cloudflared tunnel login                                   # browser auth; pick the modeltok.com zone
cloudflared tunnel create karakeep-minipc                  # writes ~/.cloudflared/<UUID>.json
cloudflared tunnel route dns <UUID> karakeep.modeltok.com  # auto-creates the CNAME
```
> **Use the tunnel's UUID** (printed by `create`, also in `cloudflared tunnel list`), not the
> name, for `route dns` — some cloudflared builds misresolve the name to another tunnel.

Then wire the credentials + ingress into `deploy/cloudflared/` (the compose `cloudflared`
service runs in locally-managed mode from this dir — no `TUNNEL_TOKEN`):
```bash
cd deploy && mkdir -p cloudflared
cp ~/.cloudflared/<UUID>.json cloudflared/
chmod 644 cloudflared/<UUID>.json                          # readable by the container's nonroot user
cat > cloudflared/config.yml <<YAML
tunnel: <UUID>
credentials-file: /etc/cloudflared/<UUID>.json
ingress:
  - hostname: karakeep.modeltok.com
    service: http://web:3000
  - service: http_status:404
YAML
```
The `<UUID>.json` is gitignored (it is secret); `config.yml` is safe to commit.

### 2. Configure
```bash
cd deploy
cp .env.example .env
# generate the two secrets:
sed -i "s|^NEXTAUTH_SECRET=.*|NEXTAUTH_SECRET=$(openssl rand -base64 36)|" .env
sed -i "s|^MEILI_MASTER_KEY=.*|MEILI_MASTER_KEY=$(openssl rand -base64 36)|" .env
# (no TUNNEL_TOKEN needed — the tunnel is configured via cloudflared/config.yml above)
```

### 3. Launch
```bash
docker compose build                  # builds `web` from source — several minutes on first run
docker compose up -d
docker compose logs -f cloudflared    # expect "Registered tunnel connection"
./pull-models.sh                      # one-time model download (can take a while on first run)
```

### 4. First login
Open **https://karakeep.modeltok.com** — the **first account created becomes admin**.
Then lock signups: add `DISABLE_SIGNUPS=true` to `.env` and `docker compose up -d`.

### 5. (Recommended) Restrict access
Add a **Cloudflare Access** application (Zero Trust → Access → Applications) over
`karakeep.modeltok.com` so only your email can reach it.

### 6. Connect clients
Install the **Chrome/Firefox extension** and **Android/iOS app**, set the server URL to
`https://karakeep.modeltok.com`, log in → one-click / share-sheet saving from X, LinkedIn, anywhere.

## AI inference (local Ollama)
Wired in `docker-compose.yml`, no external API:
| Var | Default | Role |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://ollama:11434` | bundled Ollama service |
| `INFERENCE_TEXT_MODEL` | `llama3.2` | tagging + summarization |
| `INFERENCE_IMAGE_MODEL` | `llava` | image tagging (vision-capable) |
| `EMBEDDING_TEXT_MODEL` | `nomic-embed-text` | semantic search embeddings |
| `INFERENCE_JOB_TIMEOUT_SEC` | `120` | generous for CPU-only |

To change models: set them in `.env`, then re-run `./pull-models.sh` and `docker compose up -d`.
Lighter text model for weak hardware: `llama3.2:1b`. Heavier/better: `qwen2.5:7b`.
For GPU acceleration, uncomment the `deploy:` block on the `ollama` service.

### Text inference on the NPU

On a PC with a Ryzen AI (XDNA2) NPU, tagging, summaries, image tags and the digest can run on the NPU instead,
through a native FastFlowLM server. It is about 2–4× faster, uses about 5–9× less energy per task, and leaves the
CPU free. Ollama stays for embeddings. Setup, the `.env` lines and the rollback are in
[`flm-local/README.md`](flm-local/README.md).

## Video download + transcription (local whisper-asr)
Off by default. Enable in `.env`:
```bash
CRAWLER_VIDEO_DOWNLOAD=true      # download bookmarked videos via yt-dlp
CRAWLER_TRANSCRIBE_VIDEO=true    # transcribe them via the bundled whisper-asr sidecar
```
The transcript feeds auto-tagging, summarization, and search — no external API involved.
First run pulls/caches the whisper model (`TRANSCRIPTION_MODEL`, default `base`); watch
progress with `docker compose logs -f whisper-asr`. Bigger models (`small`, `medium`) are
more accurate but slower on CPU. Transcription is asynchronous — tags/summary update a
short while after the video finishes downloading, not immediately.

## Operations
```bash
docker compose build web && docker compose up -d   # rebuild + apply source changes
docker compose pull && docker compose up -d         # update the other (non-`web`) images
docker compose logs -f web                          # app logs
docker compose down                                 # stop (volumes/data preserved)
# Backup the bookmarks DB + assets:
docker run --rm -v karakeep_data:/data -v "$PWD":/backup alpine \
  tar czf /backup/karakeep-data-backup.tar.gz -C /data .
```

### Update `web` without building on the host
The build needs several GB of memory. GitHub can do it instead (workflow `image`):
```bash
gh workflow run image.yml -R ModelTok/karakeep -f version=0.36.0
gh run download <run id> -R ModelTok/karakeep -n image       # image.tar.zst
zstd -dc image.tar.zst | docker load                         # deploy-web:0.36.0
docker tag deploy-web:latest deploy-web:previous             # the way back
docker tag deploy-web:0.36.0 deploy-web:latest
docker compose up -d --no-build --no-deps web
```

## Notes
- The host port `3000:3000` is only for LAN/first-run testing; remove it for tunnel-only exposure.
- Never commit `.env` — it holds secrets and is gitignored.
