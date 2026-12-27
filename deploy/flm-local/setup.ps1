# Installs the native (no Docker) FastFlowLM server that runs Karakeep's text inference on the NPU, and keeps it running.
#
#   .\setup.ps1                        install or repair, register the scheduled task, start the server
#   .\setup.ps1 -ZipPath <zip>         use a FastFlowLM zip already on disk instead of downloading it (still checked)
#   .\setup.ps1 -NoTask                do not register the scheduled task
#   .\setup.ps1 -BaseDir D:\flm        install somewhere else (default: %USERPROFILE%\flm-local)
#
# Safe to run again: what is already installed is verified and left alone.
# What it installs (under BaseDir, nothing system-wide, no administrator rights needed):
#   - FastFlowLM 1.0.16 for Windows (pinned release, SHA-256 checked)                app\
#   - the gemma4-it:e4b model, through `flm pull` (into FastFlowLM's own model folder)
#   - supervisor.ps1 and the scheduled task "Karakeep FLM server" (at logon and every 5 minutes)
# Requires: Windows 11 x64 with a Ryzen AI (XDNA2) NPU and its driver; `flm validate` checks this.

param(
    [string]$BaseDir = (Join-Path $env:USERPROFILE 'flm-local'),
    [string]$ZipPath,
    [switch]$NoTask
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Pinned, verified artefact. If a download no longer matches, the script stops rather than run unknown code.
$flmVersion = '1.0.16'
$flmZip = "fastflowlm_${flmVersion}_windows_amd64.zip"
$flmSha = 'a0cdc96e75818cf73d3f38cf05133b949d37ddf665cd5a0378b2ae51872a6338'
$model = 'gemma4-it:e4b'
$url = 'http://127.0.0.1:52625'

function Step([string]$text) { Write-Host "==> $text" -ForegroundColor Cyan }
function Sha256([string]$path) { (Get-FileHash $path -Algorithm SHA256).Hash.ToLower() }

# flm prints progress on stderr, which Windows PowerShell 5.1 turns into a terminating error under 'Stop':
# relax that for flm calls and check the exit code instead.
function Invoke-Flm {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $flm @args 2>&1 | ForEach-Object { "    $_" } | Write-Host } finally { $ErrorActionPreference = $prev }
    if ($LASTEXITCODE -ne 0) { throw "flm $($args -join ' ') failed (exit code $LASTEXITCODE)" }
}

$appDir = Join-Path $BaseDir 'app'
$flm = Join-Path $appDir 'flm.exe'
$marker = Join-Path $appDir '.zip-sha256'
New-Item -ItemType Directory -Force -Path $BaseDir, $appDir, (Join-Path $BaseDir 'logs') | Out-Null

# The scheduled task would see the server down while it is being replaced and could start a half-written flm.exe,
# or kill `flm pull`: pause it until the end, and put it back as it was even if setup fails.
$taskName = 'Karakeep FLM server'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$taskWasEnabled = $task -and $task.State -ne 'Disabled'
if ($taskWasEnabled) { Disable-ScheduledTask -TaskName $taskName | Out-Null }

try {
    # 1. FastFlowLM
    Step "FastFlowLM $flmVersion"
    if ((Test-Path $flm) -and (Test-Path $marker) -and ((Get-Content $marker -Raw).Trim() -eq $flmSha)) {
        Write-Host '    already installed'
    } else {
        $zip = $ZipPath
        if (-not $zip) {
            $zip = Join-Path $BaseDir $flmZip
            Invoke-WebRequest "https://github.com/ROCm/FastFlowLM/releases/download/v$flmVersion/$flmZip" -OutFile $zip -UseBasicParsing -TimeoutSec 1800
        }
        if ((Sha256 $zip) -ne $flmSha) {
            if (-not $ZipPath) { Remove-Item $zip }
            throw 'the FastFlowLM zip does not match the pinned SHA-256; not installing it'
        }
        # A running server holds its DLLs open; the supervisor starts it again at the end.
        Get-Process -Name flm -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $flm } | Stop-Process -Force
        Expand-Archive $zip -DestinationPath $appDir -Force
        if (-not $ZipPath) { Remove-Item $zip }
        Set-Content -Path $marker -Value $flmSha
        Write-Host '    installed (checksum verified)'
    }

    # 2. the NPU
    Step 'NPU check (flm validate)'
    Invoke-Flm validate

    # 3. the model (flm skips files it already has)
    Step "model $model"
    Invoke-Flm pull $model

    # 4. supervisor + scheduled task
    Step 'supervisor and scheduled task'
    Copy-Item (Join-Path $PSScriptRoot 'supervisor.ps1') (Join-Path $BaseDir 'supervisor.ps1') -Force
    if (-not $NoTask) {
        $name = $taskName
        $arg = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $BaseDir 'supervisor.ps1')`""
        $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
        $triggers = @(
            (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"),
            (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650))
        )
        $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force `
            -Description "Keeps Karakeep's local FastFlowLM server ($model on the NPU) running. Script and log: $BaseDir. Pause with Disable-ScheduledTask." | Out-Null
        Write-Host "    registered '$name' (at logon, then every 5 minutes)"
    } else {
        Write-Host '    task not registered (-NoTask)'
    }

    # 5. start now
    Step 'starting the server'
    & (Join-Path $BaseDir 'supervisor.ps1')
    $ok = $false
    # Same rule as the supervisor: no model loaded yet is fine, FLM loads it on the next request.
    try { $h = (Invoke-WebRequest "$url/health" -UseBasicParsing -TimeoutSec 10).Content | ConvertFrom-Json; $ok = ($h.status -eq 'ok') -and ((-not $h.model) -or ($h.model -eq $model)) } catch { }
    if ($ok) { Write-Host "    FLM is serving $model on $url" -ForegroundColor Green } else { Write-Host "    not healthy: see $BaseDir\logs" -ForegroundColor Red; exit 1 }
    Write-Host "`nNext: point Karakeep at it in deploy\.env (see flm-local\README.md), then 'docker compose up -d web'."
}
finally {
    # Register-ScheduledTask (step 4) leaves it enabled; this covers -NoTask and a failed run.
    if ($taskWasEnabled) { Enable-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null }
}
