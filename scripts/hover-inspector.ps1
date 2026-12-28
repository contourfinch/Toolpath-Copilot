param([Parameter(ValueFromRemainingArguments=$true)][string[]]$InspectorArguments)
$ErrorActionPreference = 'Stop'

if (-not $env:MAKERA_STUDIO_EXE) {
    $studioProcesses = @(Get-Process -Name MakeraStudio -ErrorAction SilentlyContinue)
    if ($studioProcesses.Count -ne 1 -or -not $studioProcesses[0].Path) {
        throw 'Open one supported Makera Studio, or set MAKERA_STUDIO_EXE explicitly.'
    }
    # The Node bridge still verifies the executable SHA-256 before attaching.
    $env:MAKERA_STUDIO_EXE = $studioProcesses[0].Path
}

& node (Join-Path $PSScriptRoot 'hover-inspector.mjs') @InspectorArguments
exit $LASTEXITCODE
