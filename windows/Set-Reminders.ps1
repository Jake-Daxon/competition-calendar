param([switch]$Disable)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$taskName = 'YNU Competition Calendar - Daily'
$flag = Join-Path $root 'data\reminders.enabled'
if ($Disable) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag }
    Write-Host 'Windows reminders disabled.'
    exit
}
Write-Host 'Calendar updates run on demand. Open Start.cmd and use the update button.'
