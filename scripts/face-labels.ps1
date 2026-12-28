param([Parameter(ValueFromRemainingArguments=$true)][string[]]$LabelArguments)
$ErrorActionPreference = 'Stop'
if ($LabelArguments -and $LabelArguments[0] -eq 'on' -and -not $env:MAKERA_STUDIO_EXE) {
    $studioProcesses = @(Get-Process -Name MakeraStudio -ErrorAction SilentlyContinue)
    if ($studioProcesses.Count -ne 1 -or -not $studioProcesses[0].Path) { throw 'Open one supported Makera Studio, or set MAKERA_STUDIO_EXE.' }
    $env:MAKERA_STUDIO_EXE = $studioProcesses[0].Path
}
& node (Join-Path $PSScriptRoot 'face-labels.mjs') @LabelArguments
exit $LASTEXITCODE
