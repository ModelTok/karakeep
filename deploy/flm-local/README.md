# Text inference on the NPU: a local FastFlowLM server

Karakeep's AI work (tags, summaries, image tags and the daily prasówka) can run on the **Ryzen AI NPU** instead of
the CPU. This folder installs [FastFlowLM](https://github.com/ROCm/FastFlowLM) (FLM, MIT licence) **natively on
Windows** and keeps it serving `gemma4-it:e4b` on `127.0.0.1:52625`. Docker can't reach the NPU (the WSL 2 VM has no
passthrough), so this can't run in a container. Karakeep (in Docker) talks to it through its OpenAI-compatible
provider. Karakeep's code doesn't change.

## Why

Measured on one PC (Ryzen AI 9 HX 470, Windows 11) on 2026-12-17/18:
- Karakeep's own prompts, 6 bookmarks and a 30-article prasówka, run on a copy of the database.
- Power is whole-chip RAPL. Idle was 13.3 W, and Windows has no separate NPU sensor.

| per task | CPU: Docker Ollama `qwen3.5:4b` | NPU: FLM `gemma4-it:e4b` |
|---|---|---|
| tagging | 18 s, 530–830 J | 4.7 s, 90 J |
| summary | 22 s, 650–1010 J | 8.9 s, 110 J |
| prasówka (30 articles) | 117–206 s, 3.5–5.4 kJ | 63 s, 0.7 kJ |
| image tags (8 images) | `llava`: 28–262 s, 2 broken answers | 2–9 s, all valid |

- Chip power while working was about 59 W on the CPU path and 24–33 W on the NPU path. The NPU path leaves
  the CPU cores mostly idle.
- Gemma's prasówka made 31–32 `[#id]` citations, covering 28–30 of its 30 articles, in both runs. Qwen's
  citations varied from 3 to 25 between runs.

Details: `docs/superpowers/specs/2026-12-18-npu-text-inference-design.md`.

## Install

```powershell
cd deploy
.\flm-local\setup.ps1            # idempotent: verifies what is there, installs the rest, starts the server
```

It installs under `%USERPROFILE%\flm-local`, without administrator rights:

| what | where | checked |
|---|---|---|
| FastFlowLM 1.0.16 for Windows | `app\` | pinned SHA-256 |
| `gemma4-it:e4b` | FastFlowLM's own model folder (`flm pull`) | |
| `supervisor.ps1` and, unless `-NoTask`, the scheduled task **Karakeep FLM server** | | |

- `-ZipPath <zip>` installs from a FastFlowLM zip already on disk. The SHA-256 is still checked.
- `flm validate` must find the NPU (`XDNA2`), or setup stops.

## Point Karakeep at it (`deploy\.env`)

Back it up first, because a broken `.env` takes the site down: `Copy-Item .env .env.pre-npu`. Then set or add:

```
OPENAI_API_KEY=flm-local                              # dummy: FLM has no auth, but it selects the OpenAI client
OPENAI_BASE_URL=http://host.docker.internal:52625/v1
INFERENCE_TEXT_MODEL=gemma4-it:e4b
INFERENCE_IMAGE_MODEL=gemma4-it:e4b                   # FLM serves one model at a time
INFERENCE_OUTPUT_SCHEMA=json
EMBEDDING_OPENAI_BASE_URL=http://ollama:11434/v1      # embeddings stay on Ollama's nomic-embed-text
EMBEDDING_OPENAI_API_KEY=ollama
```

- Remove `OLLAMA_THINK=false`, which no longer applies.
- Then run `docker compose -f docker-compose.yml -f docker-compose.override.yml up -d web`. This recreates only
  the web container; the tunnel stays up.
- Check it: `docker compose ps web` must show `(healthy)` within a minute or two, and the public URL must load.
  If not, roll back.

**Why embeddings point at Ollama:** Karakeep uses one provider for everything, so once `OPENAI_API_KEY` is set,
embeddings would also go to FLM, which doesn't serve `nomic-embed-text`.

## Roll back

1. `Copy-Item .env.pre-npu .env -Force`. Without that backup, put back `INFERENCE_TEXT_MODEL=qwen3.5:4b` and
   `OLLAMA_THINK=false`, and delete the other lines above.
2. Run `docker compose ... up -d web`.
3. Optionally run `Disable-ScheduledTask 'Karakeep FLM server'` and `supervisor.ps1 -Stop`.

The Ollama container keeps `qwen3.5:4b` and `llava` pulled for this.

## Operating it

```powershell
$d = "$env:USERPROFILE\flm-local"
& $d\supervisor.ps1                # start or restart flm if it needs it
& $d\supervisor.ps1 -Restart       # restart flm
& $d\supervisor.ps1 -Stop          # stop every flm.exe
Get-Content $d\logs\supervisor.log -Tail 20
Disable-ScheduledTask -TaskName 'Karakeep FLM server'    # pause the automatic checks
```

The supervisor logs only when it acts, and decides by the health check (`/health`, which names the loaded model; `/v1/models` lists every model FLM knows):
- **Not running:** starts `flm` at once.
- **Another model, or a stray `flm.exe`, on the port:** restarts at once.
- **Timeout:** waits for **3 timed-out checks in a row** (10–15 minutes) before restarting. FLM answered
  `/health` in 2–59 ms while generating (measured 2026-12-21), so a prasówka in progress doesn't trip it.
- **Repeated "serving X not gemma4-it:e4b" lines** mean something asks FLM for another model, usually a typo in
  `INFERENCE_*_MODEL` in `.env`. FLM loads whatever model a request names, and the supervisor switches it back.

Tests: `powershell -NoProfile -Command "Invoke-Pester deploy/flm-local/supervisor.Tests.ps1"` runs the
supervisor against a fake server.

**While FLM is down,** Karakeep's pages keep working, but AI jobs fail **for good**: Karakeep retries a job three
times within seconds, then marks the bookmark's tagging or summary as failed. After FLM is back, use Admin →
Background jobs → "Regenerate AI tags for failed bookmarks" and "Regenerate AI summaries for failed bookmarks";
a prasówka that failed must be triggered again (Settings → Digest). Without the scheduled task, nothing restarts
FLM after a reboot.

## Limits

- **FLM has no API key.** It listens on 127.0.0.1 only, so anything running on this PC can use it, just as with
  Ollama's port.
- **One model and one request at a time.** `INFERENCE_NUM_WORKERS` stays at 1.
- **A transparent PNG logo got no tags from any model tested.** That includes `llava`.
- **Gemma may tag a portrait with an ethnicity.** A custom "images" prompt in Karakeep can rule that out.
