param([switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $root 'windows\Resolve-Python.ps1')
$url = 'http://127.0.0.1:8766'

function Get-DesignPreview {
    $client = New-Object Net.WebClient
    $client.Proxy = $null
    try { return $client.DownloadString("$url/preview-health") | ConvertFrom-Json }
    catch { return $null }
    finally { $client.Dispose() }
}

$running = Get-DesignPreview
$revision = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot 'serve.py')).Hash
if ($running.preview -and $running.server_revision -ne $revision) {
    $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 8766 -State Listen)
    if ($listeners.Count -ne 1) { throw 'Could not identify the design preview server.' }
    $owner = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $listeners[0].OwningProcess)
    if (-not $owner -or $owner.CommandLine -notmatch '\s-m\s+preview\.serve(?:\s|$)') {
        throw 'Port 8766 belongs to a different process.'
    }
    $oldServer = Get-Process -Id $listeners[0].OwningProcess
    $oldServer | Stop-Process
    if (-not $oldServer.WaitForExit(5000)) { throw 'The previous preview server did not stop.' }
    $running = $null
}
if (-not $running.preview) {
    $bundled = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
    if (-not $env:YNU_CALENDAR_PYTHON -and (Test-Path -LiteralPath $bundled)) {
        $env:YNU_CALENDAR_PYTHON = $bundled
    }
    $python = Find-CalendarPython
    $stderr = Join-Path $root 'data\design-preview.log'
    $process = Start-Process -FilePath $python -ArgumentList '-B -m preview.serve' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardError $stderr -PassThru
    for ($i = 0; $i -lt 35; $i++) {
        if ((Get-DesignPreview).preview) { break }
        if ($process.HasExited) { throw "Preview could not start. See $stderr" }
        Start-Sleep -Milliseconds 150
    }
    if (-not (Get-DesignPreview).preview) { throw 'Preview service did not respond.' }
}
if (-not $NoOpen) { Start-Process $url }
Write-Output $url
