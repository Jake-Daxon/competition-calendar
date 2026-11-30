param([switch]$NoOpen)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Resolve-Python.ps1')
$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'calendar_app.py'
$url = 'http://127.0.0.1:8765'
function Test-Calendar {
    try {
        $client = New-Object Net.WebClient
        try {
            $client.Proxy = $null
            $client.Encoding = [Text.Encoding]::UTF8
            $payload = $client.DownloadString("$url/api/calendar") | ConvertFrom-Json
            return [bool]($payload.catalog -and $payload.series)
        } finally { $client.Dispose() }
    } catch { return $false }
}
if (Test-Calendar) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 8765 -State Listen)
    if ($listeners.Count -ne 1) { throw 'Could not identify the local calendar server.' }
    $serverId = $listeners[0].OwningProcess
    $server = Get-CimInstance Win32_Process -Filter "ProcessId = $serverId"
    $match = '\s+"' + [regex]::Escape($app) + '"\s*$'
    if (-not $server -or $server.CommandLine -notmatch $match) {
        throw 'Port 8765 is already used by a different calendar instance. Stop that instance before starting this copy.'
    }
    $process = Get-Process -Id $serverId
    $client = New-Object Net.WebClient
    $client.Proxy = $null
    try { $running = $client.DownloadString("$url/api/runtime") | ConvertFrom-Json } catch { $running = $null } finally { $client.Dispose() }
    $files = @('calendar_app.py', 'watch_sources.py', 'export_web.py', 'publish_web.py', 'receive_feedback.py')
    $files += @(Get-ChildItem -LiteralPath (Join-Path $root 'data') -Filter '*.json' -File | ForEach-Object { 'data/' + $_.Name })
    $hasUpdate = -not $running -or @($running.files.PSObject.Properties).Count -ne $files.Count
    foreach ($file in $files) {
        if ($hasUpdate) { break }
        $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $root $file)).Hash
        $hasUpdate = $running.files.$file -ne $hash
    }
    if ($hasUpdate) {
        $process | Stop-Process
        if (-not $process.WaitForExit(5000)) { throw 'The old calendar server did not stop.' }
    }
}
if (-not (Test-Calendar)) {
    $python = Find-CalendarPython
    $log = Join-Path $root 'data\startup-error.log'
    $process = Start-Process -FilePath $python -ArgumentList ('"{0}"' -f $app) -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardError $log -PassThru
    for ($i = 0; $i -lt 35; $i++) {
        if (Test-Calendar) { break }
        if ($process.HasExited) { throw "Calendar could not start. See $log" }
        Start-Sleep -Milliseconds 150
    }
    if (-not (Test-Calendar)) { throw "Calendar did not respond. See $log" }
}
if (-not $NoOpen) { Start-Process $url }
