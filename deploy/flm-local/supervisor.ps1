# FastFlowLM (FLM) supervisor (native Windows, NPU, no Docker).
#
# Keeps one local server running for Karakeep's text inference (tags, summaries, image tags, the prasówka):
#   flm serve gemma4-it:e4b    127.0.0.1:52625    OpenAI-compatible API, model on the Ryzen AI NPU
# It listens on loopback only. Karakeep (in Docker) reaches it through host.docker.internal:52625. FLM has no API key.
#
# Run by the scheduled task "Karakeep FLM server" at logon and every 5 minutes. Idempotent: a healthy server is left
# alone, so a long prasówka is never cut off.
#   healthy        /health answers within -TimeoutSec with status ok and -Model loaded (or no model loaded yet)
#   not running    connection refused: start flm now
#   wrong model    another model (or a stray flm.exe) holds the port: restart now
#   timed out      FLM may just be busy generating: restart only after 3 timed-out checks in a row
#
#   .\supervisor.ps1              check, and start or restart flm if needed
#   .\supervisor.ps1 -Restart     restart flm
#   .\supervisor.ps1 -Stop        stop every flm.exe
#   .\supervisor.ps1 -DryRun      log what would be done, start and stop nothing (the timeout count is still kept)
# Pause the automatic checks:  Disable-ScheduledTask -TaskName 'Karakeep FLM server'

param(
    [switch]$Restart,
    [switch]$Stop,
    [switch]$DryRun,
    [string]$Url = 'http://127.0.0.1:52625',
    [string]$Model = 'gemma4-it:e4b',
    [int]$TimeoutSec = 10
)

$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $MyInvocation.MyCommand.Path
$logDir = Join-Path $base 'logs'
$log = Join-Path $logDir 'supervisor.log'
$timeoutsFile = Join-Path $logDir 'timeouts.txt'
$flmExe = Join-Path $base 'app\flm.exe'
$port = ([Uri]$Url).Port
$startTimeoutSec = 120
$maxTimeouts = 3

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Log([string]$message) {
    $prefix = if ($DryRun) { '[dry-run] ' } else { '' }
    Add-Content -Path $log -Value ('{0}  {1}{2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $prefix, $message)
    if ((Get-Item $log).Length -gt 262144) { Set-Content -Path $log -Value (Get-Content $log -Tail 1500) }
}

function Get-Timeouts { if (Test-Path $timeoutsFile) { return [int](Get-Content $timeoutsFile -Raw) } else { return 0 } }
function Set-Timeouts([int]$n) { Set-Content -Path $timeoutsFile -Value $n }

# Returns 'healthy', 'down', 'timeout' or 'wrong:<ids>'.
function Get-Health {
    # Windows retries a refused connection for about 2 s, which a short timeout would report as a busy server.
    # .NET's listener table takes milliseconds; Get-NetTCPConnection goes through WMI (about 1.2 s, and can fail).
    $listening = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq $port
    if (-not $listening) { return 'down' }
    try {
        # /health names the loaded model; /v1/models lists every model FLM knows, so it cannot tell.
        $h = (Invoke-WebRequest "$Url/health" -UseBasicParsing -TimeoutSec $TimeoutSec).Content | ConvertFrom-Json
        if ($h.status -ne 'ok') { return 'down' }
        # No model loaded yet counts as healthy: FLM loads the requested model on the next request.
        if (-not $h.model -or $h.model -eq $Model) { return 'healthy' }
        return 'wrong:' + $h.model
    }
    catch [System.Net.WebException] {
        if ($_.Exception.Status -eq [System.Net.WebExceptionStatus]::Timeout) { return 'timeout' }
        return 'down'
    }
    catch { return 'down' }
}

# By name, not path: a stray flm.exe from anywhere would hold the port.
function Stop-Flm {
    foreach ($p in @(Get-Process -Name flm -ErrorAction SilentlyContinue)) {
        if ($DryRun) { Write-Log "would stop flm (pid $($p.Id))"; continue }
        try { & taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null } catch { }
        # taskkill returns before the process is gone; it may still hold the port and the log files.
        Wait-Process -Id $p.Id -Timeout 15 -ErrorAction SilentlyContinue
    }
}

function Start-Flm {
    if ($DryRun) { Write-Log 'would start flm'; return $true }
    Start-Process -FilePath $flmExe -WindowStyle Hidden -ArgumentList @('serve', $Model, '-c', '8192', '-p', $port) `
        -RedirectStandardOutput (Join-Path $logDir 'flm-out.log') -RedirectStandardError (Join-Path $logDir 'flm-err.log') | Out-Null
    for ($i = 0; $i -lt $startTimeoutSec; $i++) {
        if ((Get-Health) -eq 'healthy') { Write-Log "flm serving $Model on port ${port}: healthy"; return $true }
        Start-Sleep -Seconds 1
    }
    Write-Log "flm NOT healthy after ${startTimeoutSec}s: see flm-err.log"
    return $false
}

function Restart-Flm {
    Set-Timeouts 0
    Stop-Flm
    if (-not (Start-Flm)) { exit 1 }
    exit 0
}

try {
    if ($Stop) {
        Write-Log 'stopping flm'
        Stop-Flm
        exit 0
    }
    if ($Restart) {
        Write-Log 'restart requested'
        Restart-Flm
    }

    $health = Get-Health
    if ($health -eq 'healthy') { Set-Timeouts 0; exit 0 }
    if ($health -eq 'down') { Write-Log 'not running: starting flm'; Restart-Flm }
    if ($health -like 'wrong:*') { Write-Log ('serving {0} not {1}: restarting flm' -f $health.Substring(6), $Model); Restart-Flm }

    $n = (Get-Timeouts) + 1
    if ($n -lt $maxTimeouts) {
        Set-Timeouts $n
        Write-Log ('health check timed out ({0} of {1}), waiting' -f $n, $maxTimeouts)
        exit 0
    }
    Write-Log ('health check timed out {0} times: restarting flm' -f $maxTimeouts)
    Restart-Flm
}
catch {
    Write-Log ('supervisor error: ' + $_.Exception.Message)
    exit 1
}
