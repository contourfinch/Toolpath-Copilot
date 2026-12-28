# Run from a checkout with the supported Studio installation available.
param([Parameter(Mandatory)][string]$Studio)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$acct=Join-Path ([IO.Path]::GetTempPath()) ('makera smoke '+[guid]::NewGuid().ToString())
$step=Join-Path $acct 'Demo Block.step'
$job=Join-Path $acct 'Documents\CAM Projects\Demo Block'
$moved=Join-Path $acct 'Moved Job'
$registration=Join-Path $acct '.toolpath-copilot\install.json'
$skill=Join-Path $acct '.agents\skills\toolpath-copilot\SKILL.md'
$claude=Join-Path $acct '.claude\skills\toolpath-copilot\SKILL.md'
$null=New-Item -ItemType Directory -Path $acct
Write-Host "Isolated account $acct"
function Assert-MakeraProject([string]$Folder) {
    $cmd=Join-Path $Folder 'cam.cmd'
    $status=& $cmd cam_project_status | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $status.faces -ne 6) { throw 'Unexpected offline model status' }
    $json=Get-Content -LiteralPath "$Folder\.mcp.json" -Raw | ConvertFrom-Json
    if ($json.mcpServers.makera.env.MAKERA_INTERACTIVE_ROOT -ne $Folder) { throw 'Stale project root' }
    if ((git -C $Folder status --porcelain)) { throw 'Unexpected tracked edits' }
}
& "$root\install.ps1" -Studio $Studio -Harness Both -UserRoot $acct
& "$root\doctor.ps1" -UserRoot $acct
if (!(Test-Path -LiteralPath $skill) -or !(Test-Path -LiteralPath $claude)) {throw 'Skill registration failed'}
& "$root\.venv\Scripts\python.exe" -c 'from build123d import Box,export_step;import sys; export_step(Box(10,8,6),sys.argv[1])' $step
if ($LASTEXITCODE -ne 0) {throw 'Cannot generate synthetic STEP'}
& "$root\project.ps1" -Step $step -UserRoot $acct
Assert-MakeraProject $job
$head=git -C $job rev-parse HEAD
& "$root\project.ps1" -Step $step -UserRoot $acct
if ((Resolve-Path -LiteralPath $job).Path -ne $job -or [IO.Path]::GetDirectoryName($moved) -ne $acct) {throw 'Unexpected move paths'}
Move-Item -LiteralPath $job -Destination $moved
& "$root\project.ps1" -Project $moved -Refresh -UserRoot $acct
Assert-MakeraProject $moved
if ($head -ne (git -C $moved rev-parse HEAD)) {throw 'Refresh changed the job revision'}
Add-Content -LiteralPath $skill -Value '# local edit'
try { & "$root\uninstall.ps1" -UserRoot $acct; throw 'Lost local edits' }
catch { if ($_.Exception.Message -notmatch 'exit code') { throw } }
if (!(Test-Path -LiteralPath $registration)) {throw 'Lost registration'}
Copy-Item -LiteralPath $claude -Destination $skill
& "$root\uninstall.ps1" -UserRoot $acct
if ((Test-Path -LiteralPath $registration) -or (Test-Path -LiteralPath $skill) -or (Test-Path -LiteralPath $claude)) {throw 'Uninstall incomplete'}
if (!(Test-Path -LiteralPath "$moved\dashboard\index.html")) {throw 'Lost saved dashboard'}
Write-Host 'PASS install, doctor, intake, resume, move, refresh, preservation and removal.'
