function Find-CalendarPython {
    $paths = @($env:YNU_CALENDAR_PYTHON)
    $paths += @(Get-Command python.exe, python3.exe -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notlike '*\AppData\Local\Microsoft\WindowsApps\*' } |
        Select-Object -ExpandProperty Source)
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($node) {
        $deps = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $node.Source))
        if ($deps) { $paths += Join-Path $deps 'python\python.exe' }
    }
    function Test-PythonCandidate($candidate) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            & $candidate -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>$null
            return $LASTEXITCODE -eq 0
        }
        return $false
    }
    foreach ($candidate in $paths) {
        if (Test-PythonCandidate $candidate) { return $candidate }
    }
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue 2>$null
        foreach ($package in $packages) {
            $candidate = Join-Path $package.InstallLocation 'dependencies\python\python.exe'
            if (Test-PythonCandidate $candidate) { return $candidate }
        }
    }
    throw 'Python 3.10 or newer was not found. Install Python or set YNU_CALENDAR_PYTHON to python.exe.'
}
