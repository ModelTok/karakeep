# Karakeep text inference on the NPU: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Karakeep's tagging, summaries, image tags and Polish prasówka run on the NPU with `gemma4-it:e4b`,
served by FastFlowLM (FLM) and kept running by a scheduled task.

**Architecture:** FLM runs natively on Windows (Docker can't reach the NPU), listening on 127.0.0.1:52625.
Karakeep's existing OpenAI-compatible provider reaches it through `host.docker.internal`. A supervisor script,
modelled on `deploy/basal-local/supervisor.ps1`, keeps it running. Embeddings stay on Docker Ollama. Karakeep's
code doesn't change.

**Tech stack:** PowerShell 5.1, Pester 3.4 (already installed), FastFlowLM 1.0.16, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-18-npu-text-inference-design.md`

## Global constraints

- **FLM release:** 1.0.16, from
  `https://github.com/ROCm/FastFlowLM/releases/download/v1.0.16/fastflowlm_1.0.16_windows_amd64.zip`.
  - SHA-256 `a0cdc96e75818cf73d3f38cf05133b949d37ddf665cd5a0378b2ae51872a6338`, 53,490,949 bytes.
  - The same file is already at `C:\Users\bartl\flm-spike\dl\fastflowlm_1.0.16_windows_amd64.zip`.
- **Server:** model `gemma4-it:e4b`, command `flm serve gemma4-it:e4b -c 8192 -p 52625`, URL
  `http://127.0.0.1:52625`. It listens on 127.0.0.1 only.
- **Install directory:** `%USERPROFILE%\flm-local`, containing `app\`, `logs\` and `supervisor.ps1`. The repo
  holds only `deploy/flm-local/{setup.ps1,supervisor.ps1,supervisor.Tests.ps1,README.md}`.
- **Scheduled task:** "Karakeep FLM server". It runs at logon and every 5 minutes, with the same settings as
  "Karakeep Basal server".
- **Unchanged settings:** `INFERENCE_CONTEXT_LENGTH=4096`, `INFERENCE_JOB_TIMEOUT_SEC=120`,
  `INFERENCE_NUM_WORKERS=1`.
- **No changes to Karakeep code** under `apps/` or `packages/`.
- **Writing:** UK English in docs, comments and commit messages. Match the house style of `basal-local`.
- **Git:** karakeep is a fork. Push only to `origin`, and only after Bart says so. Never open an upstream PR.
  Never commit `deploy/.env`.
- **Branch:** the main checkout's `feat/polish-digest-prompt` has unrelated uncommitted work. Do everything on a
  new branch `feat/npu-text-inference` from `main`, in its own worktree (superpowers:using-git-worktrees). Move
  the untracked spec and this plan there.
- **Confirmations:** ask Bart before downloading, before deleting the spike files, and before pushing.

## Review focus

1. **FLM is down while Karakeep has AI work.** Only the AI jobs may fail. The site must keep returning 200, and
   the jobs must succeed once FLM is back. Tested in Task 3, Step 6.
2. **A health check lands during a long prasówka** while FLM is busy. A timeout must not restart the server
   until three checks in a row have timed out. Tested in Task 1 (`times out three times`) and Task 2, Step 4
   (does `/v1/models` answer during generation?).
3. **A stray `flm.exe` holds port 52625,** such as the spike copy serving a different model. The supervisor must
   replace it. Tested in Task 1 (`wrong model`).
4. **After a reboot,** FLM must come back on its own. The task is tested in Task 2, Step 5. A real reboot is
   for Bart to try.
5. **A mistake in `deploy/.env`** fails Karakeep's config validation and takes the site down. Task 3, Step 4
   checks the container's health and the public URL immediately, with the rollback in hand.

---

### Task 1: Supervisor and its tests

**Files:**
- Create: `deploy/flm-local/supervisor.ps1`
- Test: `deploy/flm-local/supervisor.Tests.ps1`

**Interfaces:**
- Produces: `supervisor.ps1 [-Restart] [-Stop] [-DryRun] [-Url <string>] [-Model <string>] [-TimeoutSec <int>]`
  - Defaults: `-Url 'http://127.0.0.1:52625'`, `-Model 'gemma4-it:e4b'`, `-TimeoutSec 10`.
  - `$base` is the script's own folder. FLM is at `$base\app\flm.exe`, the log at `$base\logs\supervisor.log`,
    and the timeout counter at `$base\logs\timeouts.txt`.
  - Exit code: 0 when healthy or started, 1 when starting failed.
- Log lines (the tests match these):
  - `not running: starting flm`
  - `serving <ids> not <model>: restarting flm`
  - `health check timed out (<n> of 3), waiting`
  - `health check timed out 3 times: restarting flm`
  - Under `-DryRun`, prefix `[dry-run] ` and log `would start flm` in place of starting it.

- [ ] **Step 1: Write the failing tests**

In `supervisor.Tests.ps1` (Pester 3.4 syntax: `Should Be`, `Should Match`):
- **Fixture.** Copy `supervisor.ps1` to `$TestDrive`.
- **Fake server.** A helper starts a `System.Net.HttpListener` in a `Start-Job` on
  `http://127.0.0.1:52699/`. It answers `/v1/models` with `{"data":[{"id":"<id>"}]}`, after an optional
  `-DelaySec`.
- **Run.** Every test runs the copy with
  `-DryRun -Url http://127.0.0.1:52699 -TimeoutSec 1`.

```powershell
It 'healthy: model listed, nothing logged'          # fake id gemma4-it:e4b -> exit 0; log missing or has no 'would'
It 'wrong model: restarts at once'                  # fake id qwen3.5:4b   -> log Should Match 'serving qwen3.5:4b not gemma4-it:e4b'; 'would start flm'
It 'not running: starts at once'                    # no fake server        -> log Should Match 'not running: starting flm'
It 'times out three times before restarting'        # fake DelaySec 3; run 3x -> '\(1 of 3\)', '\(2 of 3\)', then 'timed out 3 times'
It 'a healthy check resets the timeout count'       # slow, healthy, slow    -> last line Should Match '\(1 of 3\)'
```

- [ ] **Step 2: Run them and check they fail**

Run: `powershell -NoProfile -Command "Invoke-Pester deploy/flm-local/supervisor.Tests.ps1"`

Expected: 5 failures, because `supervisor.ps1` doesn't exist yet.

- [ ] **Step 3: Write `supervisor.ps1`**

Copy the structure of `deploy/basal-local/supervisor.ps1`: the header comment, the `Write-Log` with its size
cap, `Wait-Healthy` with `$startTimeoutSec = 120`, and the `try`/`catch` that logs `supervisor error`.

What differs:
- **The health check** is `Invoke-WebRequest "$Url/v1/models" -TimeoutSec $TimeoutSec`.
  - Tell a timeout apart from a refused connection with `WebException.Status` (`Timeout`, as against
    `ConnectFailure` and the rest).
  - Healthy means the `data[].id` list contains `$Model`. A healthy check sets the counter to 0.
- **Stopping** kills every `flm.exe` by process name, not by path. A stray copy anywhere would hold port 52625.
- **Starting** runs
  `Start-Process "$base\app\flm.exe" -WindowStyle Hidden -ArgumentList 'serve',$Model,'-c','8192','-p',<port from $Url>`,
  with stdout and stderr redirected to `logs\flm-out.log` and `logs\flm-err.log`.
- **`-DryRun`** only skips stopping and starting. The counter is still saved, so that the timeout tests work.
  Say so in the header comment.

- [ ] **Step 4: Run the tests and check they pass**

Same command as Step 2. Expected: `Passed: 5 Failed: 0`.

- [ ] **Step 5: Commit**

```bash
git add deploy/flm-local/supervisor.ps1 deploy/flm-local/supervisor.Tests.ps1 docs/superpowers/specs/2026-12-18-npu-text-inference-design.md docs/superpowers/plans/2026-12-18-npu-text-inference.md
git commit -F <message file>   # "feat(deploy): supervisor for the local FLM (NPU) server" + attribution line
```

### Task 2: Setup script, README and install

**Files:**
- Create: `deploy/flm-local/setup.ps1`, `deploy/flm-local/README.md`
- Modify: `deploy/README.md`, adding a short "Text inference on the NPU" section that links to
  `flm-local/README.md`, next to where Basal is mentioned.

**Interfaces:**
- Consumes: `supervisor.ps1` from Task 1. Setup copies it to `%USERPROFILE%\flm-local\supervisor.ps1`.
- Produces: `setup.ps1 [-BaseDir <string>] [-ZipPath <string>] [-NoTask]`
  - `-ZipPath` uses a zip already on disk in place of downloading one. The SHA-256 is checked either way.
  - Afterwards, `http://127.0.0.1:52625/v1/models` lists `gemma4-it:e4b`, and the task "Karakeep FLM server"
    exists.

- [ ] **Step 1: Write `setup.ps1`**

Follow `deploy/basal-local/setup.ps1`: its header, `Step`/`Sha256`/`Download` helpers, and the
scheduled-task block (same triggers, principal and settings; Description names FLM and the NPU). The steps are:
1. Get the zip, from `-ZipPath` or by download. Stop if the SHA-256 differs from the global constraint.
2. Unpack to `$BaseDir\app` unless `app\flm.exe` already exists and `app\.zip-sha256` matches. Write that marker
   after unpacking.
3. Run `& $flm validate`. Stop with its output if the exit code is not 0.
4. Run `& $flm pull gemma4-it:e4b`.
5. Copy the supervisor and register the task, unless `-NoTask` is given.
6. Run the supervisor, then check that `/v1/models` lists the model. Print green on success. Otherwise print
   red and exit 1.

- [ ] **Step 2: Write `deploy/flm-local/README.md`**

Mirror `basal-local/README.md`. Cover what it is and why (the measurements from the spec, briefly), setup,
health check, logs, pausing (`Disable-ScheduledTask`), the switch, and the rollback. Take the `.env` lines and
the rollback from the spec's Design section.

- [ ] **Step 3: Install. Ask Bart first if this would download.**

Run:
`powershell -NoProfile -ExecutionPolicy Bypass -File deploy/flm-local/setup.ps1 -ZipPath C:\Users\bartl\flm-spike\dl\fastflowlm_1.0.16_windows_amd64.zip`

Expected: the green healthy line. Then run it a second time and expect nothing unpacked or pulled again.

- [ ] **Step 4: Check whether `/v1/models` answers while FLM is generating**

Start one long chat completion against `:52625`, for example a 400-word answer. While it runs, time
`Invoke-WebRequest http://127.0.0.1:52625/v1/models -TimeoutSec 10`, and record the result in
`flm-local/README.md`:
- If it answers, note that.
- If it blocks, note that the 3-timeout rule is what protects a prasówka.

- [ ] **Step 5: Check that the scheduled task restarts FLM**

Run `supervisor.ps1 -Stop`, then `Start-ScheduledTask 'Karakeep FLM server'`. Within 2 minutes, `/v1/models`
should list `gemma4-it:e4b`, and `logs\supervisor.log` should show `not running: starting flm`.

- [ ] **Step 6: Commit**

```bash
git add deploy/flm-local/setup.ps1 deploy/flm-local/README.md deploy/README.md
git commit -F <message file>   # "feat(deploy): install and supervise FastFlowLM for NPU inference"
```

### Task 3: Switch Karakeep to the NPU and verify

**Files:**
- Modify: `deploy/.env` (git-ignored, so not committed). Back it up first to
  `%USERPROFILE%\flm-local\env-backup-pre-npu`, outside the repo, because it holds secrets.

**Interfaces:**
- Consumes: a healthy FLM from Task 2.

- [ ] **Step 1: Back up `.env` and check that FLM can be reached from the web container**

Run:
`docker exec deploy-web-1 node -e "fetch('http://host.docker.internal:52625/v1/models').then(r=>console.log(r.status))"`

Expected: `200`.

- [ ] **Step 2: Edit `deploy/.env`**

- Set `INFERENCE_TEXT_MODEL=gemma4-it:e4b`.
- Delete `OLLAMA_THINK=false`.
- Add the six other lines from the spec: `OPENAI_API_KEY=flm-local`,
  `OPENAI_BASE_URL=http://host.docker.internal:52625/v1`, `INFERENCE_IMAGE_MODEL=gemma4-it:e4b`,
  `INFERENCE_OUTPUT_SCHEMA=json`, `EMBEDDING_OPENAI_BASE_URL=http://ollama:11434/v1` and
  `EMBEDDING_OPENAI_API_KEY=ollama`.

- [ ] **Step 3: Recreate only the web container**

From `deploy/`, run `docker compose -f docker-compose.yml -f docker-compose.override.yml config --quiet`, then
`docker compose -f docker-compose.yml -f docker-compose.override.yml up -d web`.

- [ ] **Step 4: Check the site is up**

Within 2 minutes, `docker ps` should show `deploy-web-1` as `(healthy)`, and
`curl -s -o /dev/null -w '%{http_code}' https://karakeep.modeltok.com/api/health` should return `200`.

If either fails, put the backup `.env` back and run `up -d web` again.

- [ ] **Step 5: Run the real AI paths**

1. Add one new public link bookmark in the web UI (Bart is signed in, in the browser pane). Within 2 minutes it
   should have tags and a summary, and `docker logs deploy-web-1` should show no inference errors.
2. Run Settings → Digest → Trigger digest. The prasówka bookmark should appear in Polish, cite its sources with
   `[#id]`, and finish within the 120 s job timeout.
3. While those run, `docker stats` should show `deploy-ollama-1` at about 0% CPU.

- [ ] **Step 6: Check what happens while FLM is down (review focus 1)**

1. Run `supervisor.ps1 -Stop`, then add another bookmark.
2. The site should still return 200, and the web log should show the inference job failing.
3. Run `supervisor.ps1` and wait for Karakeep's retry. The bookmark should then get its tags. If it doesn't,
   record how to re-run inference for it in the README.

### Task 4: Wrap up

**Files:**
- Modify: memory `project-karakeep-selfhost.md` (outside the repo). Record:
  - inference is now FLM `gemma4-it:e4b` on the NPU
  - the "Karakeep FLM server" task
  - the rollback, and why `llava` and `qwen3.5:4b` stay pulled

- [ ] **Step 1: Update memory and run the tests once more**

Run the `Invoke-Pester` command from Task 1. Expected: 5 passed.

- [ ] **Step 2: Ask Bart, then clean up the spike**

Ask before deleting:
- `C:\Users\bartl\AppData\Local\Temp\claude\s\593360065182\scratchpad\bench\`, which holds the database
  snapshot and the copied images
- `C:\Users\bartl\flm-spike\`
- the `bench-ollama-relay` container, if it still exists

Keep FLM's downloaded models; the new install uses them.

- [ ] **Step 3: Ask Bart, then push and open a PR**

Push the branch to `origin` and open a PR into `ModelTok/karakeep` `main`, never upstream.
