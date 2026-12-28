param([string]$UserRoot=$HOME)
. "$PSScriptRoot\scripts\host.ps1"
$info = Get-MakeraRegistration $UserRoot
if (!$info) { throw 'No registered Toolpath Copilot. Run install.ps1.' }
Test-MakeraHost
Invoke-MakeraWithEnvironment $info.studio {
    Invoke-MakeraProcess 'node.exe' @("$Checkout\scripts\check-cam.mjs")
    Invoke-MakeraProcess 'node.exe' @("$Checkout\scripts\management.mjs",'doctor',$UserRoot,'Registered',$info.studio)
}
