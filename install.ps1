[CmdletBinding()]
param([ValidateSet('Codex','Claude','Both')][string]$Harness='Codex',
      [string]$Studio=$env:MAKERA_STUDIO_EXE,[string]$UserRoot=$HOME,[switch]$Bootstrap,[switch]$Repair)
. "$PSScriptRoot\scripts\host.ps1"
$UserRoot = [IO.Path]::GetFullPath($UserRoot)
$old = Get-MakeraRegistration $UserRoot
if (!$Studio -and $old) { $Studio=$old.studio }
$Studio = Find-MakeraStudio $Studio
Test-MakeraHost -Bootstrap:$Bootstrap
$node = (Get-Command node.exe).Source
if ($Repair -or !(Test-Path -LiteralPath "$Checkout\node_modules\frida\package.json")) {
    Push-Location -LiteralPath $Checkout
    try { Invoke-MakeraProcess 'npm.cmd' @('ci','--no-fund','--no-audit') } finally { Pop-Location }
}
Invoke-MakeraWithEnvironment $Studio {
    Invoke-MakeraProcess $node @("$Checkout\scripts\check-cam.mjs",'--install')
    Invoke-MakeraProcess $node @("$Checkout\scripts\management.mjs",'install',$UserRoot,$Harness,$Studio)
}
