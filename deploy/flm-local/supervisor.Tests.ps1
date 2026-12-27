# Tests for supervisor.ps1 (Pester 3.4, which ships with Windows PowerShell 5.1).
#
#   powershell -NoProfile -Command "Invoke-Pester deploy/flm-local/supervisor.Tests.ps1"
#
# Each test runs a copy of the supervisor with -DryRun against a fake FLM server on 127.0.0.1:52699, so nothing
# is started or stopped and the real server on 52625 is never touched.

$src = Join-Path $PSScriptRoot 'supervisor.ps1'
$port = 52699
$url = "http://127.0.0.1:$port"

# A stand-in for `flm serve`: answers /health with the loaded model, after an optional delay. It runs as its own
# process, killed by pid afterwards: a background job blocked in GetContext() cannot be stopped.
function Start-FakeFlm([string]$Id, [int]$DelaySec = 0) {
    $script = @"
`$listener = New-Object System.Net.HttpListener
`$listener.Prefixes.Add('http://127.0.0.1:$port/')
`$listener.Start()
while (`$true) {
    `$ctx = `$listener.GetContext()
    if ($DelaySec) { Start-Sleep -Seconds $DelaySec }
    `$body = [Text.Encoding]::UTF8.GetBytes('{"status":"ok","model":"$Id"}')
    `$ctx.Response.ContentType = 'application/json'
    try { `$ctx.Response.OutputStream.Write(`$body, 0, `$body.Length); `$ctx.Response.Close() } catch { }
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    $proc = Start-Process powershell -ArgumentList '-NoProfile', '-EncodedCommand', $encoded -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 75; $i++) {
        try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', $port); $c.Close(); return $proc }
        catch { Start-Sleep -Milliseconds 200 }
    }
    Stop-FakeFlm $proc
    throw 'the fake FLM server did not start'
}

function Stop-FakeFlm($proc) {
    if ($proc) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue; $proc.WaitForExit(5000) | Out-Null }
}

function Invoke-Supervisor {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $TestDrive 'supervisor.ps1') -DryRun -Url $url -TimeoutSec 1 | Out-Null
    return $LASTEXITCODE
}

function Get-Log {
    $log = Join-Path $TestDrive 'logs\supervisor.log'
    if (Test-Path $log) { return (Get-Content $log -Raw) } else { return '' }
}

function Get-LastLogLine { $lines = @((Get-Log) -split "`r?`n" | Where-Object { $_ }); return $lines[-1] }

Describe 'supervisor.ps1' {
    BeforeEach {
        Copy-Item $src (Join-Path $TestDrive 'supervisor.ps1') -Force
        Remove-Item (Join-Path $TestDrive 'logs') -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'healthy: model listed, nothing logged' {
        $fake = Start-FakeFlm 'gemma4-it:e4b'
        try { $code = Invoke-Supervisor } finally { Stop-FakeFlm $fake }
        $code | Should Be 0
        (Get-Log) | Should Not Match 'would'
    }

    It 'wrong model: restarts at once' {
        $fake = Start-FakeFlm 'qwen3.5:4b'
        try { $code = Invoke-Supervisor } finally { Stop-FakeFlm $fake }
        $code | Should Be 0
        (Get-Log) | Should Match 'serving qwen3\.5:4b not gemma4-it:e4b: restarting flm'
        (Get-Log) | Should Match 'would start flm'
    }

    It 'no model loaded yet: healthy, FLM loads it on the next request' {
        $fake = Start-FakeFlm ''
        try { $code = Invoke-Supervisor } finally { Stop-FakeFlm $fake }
        $code | Should Be 0
        (Get-Log) | Should Not Match 'would'
    }

    It 'not running: starts at once' {
        $code = Invoke-Supervisor
        $code | Should Be 0
        (Get-Log) | Should Match 'not running: starting flm'
        (Get-Log) | Should Match 'would start flm'
    }

    It 'times out three times before restarting' {
        $fake = Start-FakeFlm 'gemma4-it:e4b' -DelaySec 3
        try {
            Invoke-Supervisor | Out-Null
            (Get-Log) | Should Match 'health check timed out \(1 of 3\), waiting'
            (Get-Log) | Should Not Match 'would start'
            Invoke-Supervisor | Out-Null
            (Get-Log) | Should Match 'health check timed out \(2 of 3\), waiting'
            (Get-Log) | Should Not Match 'would start'
            Invoke-Supervisor | Out-Null
        } finally { Stop-FakeFlm $fake }
        (Get-Log) | Should Match 'health check timed out 3 times: restarting flm'
        (Get-Log) | Should Match 'would start flm'
    }

    It 'a healthy check resets the timeout count' {
        $fake = Start-FakeFlm 'gemma4-it:e4b' -DelaySec 3
        try { Invoke-Supervisor | Out-Null } finally { Stop-FakeFlm $fake }
        $fake = Start-FakeFlm 'gemma4-it:e4b'
        try { Invoke-Supervisor | Out-Null } finally { Stop-FakeFlm $fake }
        $fake = Start-FakeFlm 'gemma4-it:e4b' -DelaySec 3
        try { Invoke-Supervisor | Out-Null } finally { Stop-FakeFlm $fake }
        Get-LastLogLine | Should Match 'health check timed out \(1 of 3\), waiting'
    }
}
