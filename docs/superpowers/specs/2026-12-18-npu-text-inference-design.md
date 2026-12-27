# Karakeep text inference on the NPU (short design)

Date: 2026-12-18. Size: a small change (deploy configuration plus a supervisor script; no Karakeep code).

## Intent

Move all of Karakeep's text inference (tagging, summaries and the Polish prasówka) off the CPU and onto the
Ryzen AI 9 HX 470's NPU (XDNA2). Bart's reasons: free the CPU, and use the NPU, which sits idle today.

Today the work runs on Docker Ollama with `qwen3.5:4b` on 6 CPU cores. It takes about 18 s per tag and
about 2–3.5 minutes per prasówka, with the chip at about 59 W while it runs.

## What the spike measured (2026-12-17)

Six bookmarks, three summaries and one 30-article prasówka, on a copy of the database. Power is whole-chip RAPL
(Windows exposes no separate NPU sensor), and idle is 13.3 W.

| Per task | CPU, Ollama `qwen3.5:4b` | NPU, FLM `qwen3.5:4b` | NPU, FLM `gemma4-it:e4b` |
|---|---|---|---|
| Tagging | 18 s, 530–830 J | 3.6 s, 60 J | 4.7 s, 90 J |
| Summary | 22 s, 650–1010 J | 7.7 s, 130 J | 8.9 s, 110 J |
| Prasówka | 117–206 s, 3.5–5.4 kJ | 49–73 s, 0.6 kJ | 62–63 s, 0.7 kJ |
| Prasówka sources cited (`[#id]`) | 25, 22, 3 | 3, 11 | 32, 31 |

- The CPU figures are a range because a GitHub Actions job in the `debian-runners` WSL distro shared the VM
  during the cleanest CPU run.
- Every run returned valid JSON tags.
- Gemma's prasówka cited its sources consistently and its Polish was clean. Qwen's citations varied from run
  to run on both CPU and NPU, and it let some English slip in.

## Goals

- All text inference on the NPU with `gemma4-it:e4b`, served by FastFlowLM (FLM) on Windows.
- The NPU server comes back by itself after a reboot or a crash, like the Basal server does.
- Rolling back to Ollama is one edit to `deploy/.env` plus a restart of the web container.

## Non-goals

- Changing Karakeep's code. The existing OpenAI-compatible provider does the job.
- Raising `INFERENCE_CONTEXT_LENGTH` above 4096. FLM is started with 8192, so there is room to do it later.
- Removing the Ollama container. It stays for embeddings and for rollback.
- Tuning image tags. There are no image bookmarks today (the 16 asset bookmarks are PDFs), and Gemma already
  beats `llava` on speed and reliability (see "Calls I made").

## Anti-goals

- The CPU ends up busier than now, for example from a supervisor polling too often or FLM spinning on the CPU.
- The prasówka gets worse than today's: fewer cited sources or poorer Polish.
- Karakeep's pages go down because FLM is down. Only the AI jobs may fail, and they retry.

## Constraints

- **Docker can't reach the NPU.** The WSL 2 VM has no NPU passthrough, so the server must run natively on
  Windows. Containers reach it through `host.docker.internal`; this was tested from the web container and
  returned 200.
- **FLM has no API key option.** It listens on 127.0.0.1 only, so anything running on this PC can use it, as
  with Ollama on its published port today.
- **FLM serves one model at a time.** So `INFERENCE_IMAGE_MODEL` must be the same model as the text model.
- **On FLM, Qwen broke on images with a strict schema.** An image request with `json_schema` gave garbage on
  Qwen in the spike. Gemma handled both `json` and `structured` (see the image check below).
  `INFERENCE_OUTPUT_SCHEMA=json` is still the setting, because it is what every NPU text run used.
- **Karakeep uses a single provider.** Setting `OPENAI_API_KEY` switches text and images to the
  OpenAI-compatible client (`InferenceClientFactory`). Embeddings follow too unless `EMBEDDING_OPENAI_BASE_URL`
  is set.

## Approaches

1. **FLM on Windows, used through Karakeep's OpenAI-compatible provider, kept running by a scheduled-task
   supervisor.** Picked.
   - No code change.
   - It follows the Basal pattern already in `deploy/basal-local`.
   - It is the setup the spike measured.
2. **NPU only for the prasówka, Ollama for tags and summaries.** Rejected.
   - It needs a per-task client in Karakeep's code.
   - It goes against "move all text inference to the NPU".
3. **AMD Lemonade or ONNX Runtime GenAI (Ryzen AI SDK) instead of FLM.** Rejected for now.
   - It means a heavier install and a different model format.
   - Nothing on this machine has measured it, while FLM already works here.

## Design

**`deploy/flm-local/`**, committed. Like `basal-local`, it holds only scripts. Setup installs into
`%USERPROFILE%\flm-local`, which holds `app\`, `logs\` and the running copy of the supervisor.

- `setup.ps1`
  - Downloads FastFlowLM at a pinned version (1.0.16) from its GitHub release.
  - Checks the SHA-256 and unpacks it to `%USERPROFILE%\flm-local\app\`.
  - Pulls `gemma4-it:e4b`.
  - Registers the scheduled task "Karakeep FLM server" to run at logon and every 5 minutes.
- `supervisor.ps1`, with the same switches as Basal's (`-Restart`, `-Stop`, `-DryRun`)
  - Healthy means `GET http://127.0.0.1:52625/v1/models` answers within 10 s and lists `gemma4-it:e4b`.
  - Otherwise it stops any stray `flm.exe` and starts `flm serve gemma4-it:e4b -c 8192` hidden, logging to
    `logs/`.
  - It never restarts a healthy server, so a long prasówka is never cut off.
- `README.md` covering what it is, how to set it up, pause it and roll back.

**`deploy/.env`**, git-ignored, so the change is local:

```
OPENAI_API_KEY=flm-local                              # dummy: FLM has no auth, but it selects the OpenAI client
OPENAI_BASE_URL=http://host.docker.internal:52625/v1
INFERENCE_TEXT_MODEL=gemma4-it:e4b
INFERENCE_IMAGE_MODEL=gemma4-it:e4b
INFERENCE_OUTPUT_SCHEMA=json
EMBEDDING_OPENAI_BASE_URL=http://ollama:11434/v1      # embeddings stay on Ollama's nomic-embed-text
EMBEDDING_OPENAI_API_KEY=ollama
```

- Remove `OLLAMA_THINK=false`, which no longer applies.
- Keep `OLLAMA_BASE_URL` (set in the compose file). It is ignored while `OPENAI_API_KEY` is set.
- Today no embeddings are stored (no embeddings table exists), so pointing embeddings at Ollama only keeps
  semantic search working as it does now.

**Unchanged:**
- `INFERENCE_CONTEXT_LENGTH=4096`, `INFERENCE_JOB_TIMEOUT_SEC=120` and `INFERENCE_NUM_WORKERS=1`. One worker
  suits FLM's one-request-at-a-time server.
- The Basal ranking that runs before the prasówka.
- The Docker watchdog.

**Order of the switch:**
1. Run the setup and check that the supervisor is healthy.
2. Edit `.env`.
3. Run `docker compose up -d web`, which recreates only the web container; the tunnel stays up.
4. Re-tag one bookmark and summarise one, then run one prasówka.
5. Compare against the spike's results and check the web container's logs for errors.

**Rollback:** remove the `OPENAI_*`, `EMBEDDING_OPENAI_*` and `INFERENCE_OUTPUT_SCHEMA` lines, put back
`INFERENCE_TEXT_MODEL=qwen3.5:4b` and `OLLAMA_THINK=false`, then `docker compose up -d web`. After that, run
`Disable-ScheduledTask 'Karakeep FLM server'` and `supervisor.ps1 -Stop`.

## Calls I made (check these)

- **`gemma4-it:e4b` rather than `gemma4-mtp:e4b`.** They are equally fast (130 s and 132 s for the full spike
  run), but `-mtp` used 60% more CPU time (170 s against 106 s), and freeing the CPU is the goal.
- **The supervisor sits in the repo next to Basal's,** not in `C:\Users\bartl\karakeep-watchdog`, so the
  deploy folder stays the one place to look.
- **Images: tested on 2026-12-18.** Eight stored images went through Karakeep's own image-tagging path
  (`buildImagePrompt` and `inferFromImage` with the tag schema). They were web screenshots, banner photos in
  WebP, JPEG and PNG, a PDF-page screenshot and a lecture slide.
  - **Gemma on the NPU:** valid tags for every image, 2–9 s each, in both `json` and `structured` mode. It also
    read the text in the screenshots correctly (elliptic curves, Z3/SMT, a software-quality blog).
  - **Today's `llava` on the CPU:** 28–262 s per image. Two images produced runaway output with broken JSON
    (240 s or more), which would hit the 120 s job timeout in production. Several of its tags were generic
    (`text`, `app`, `read-it-later`).
  - **A transparent PNG logo got no tags from any model.**
  - Gemma tagged a portrait with an ethnicity (`caucasian`). A custom "images" prompt in Karakeep can rule that
    out if it matters.
  - LLM OCR is off (`OCR_USE_LLM` unset), so tagging is the only use of images.
- **The Ollama container keeps its 6-CPU cap.** It will mostly sit idle, and `qwen3.5:4b` stays pulled for
  rollback.

## Left to the builder

- How to detect a hung FLM server, as opposed to a slow one. Suggestion: one timed-out health check is not
  enough; restart after three in a row.
- The exact wording of the README and the log format. Match `basal-local`.
