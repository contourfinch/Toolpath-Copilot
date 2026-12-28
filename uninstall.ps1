param([string]$UserRoot=$HOME)
. "$PSScriptRoot\scripts\host.ps1"
Invoke-MakeraProcess 'node.exe' @("$Checkout\scripts\management.mjs",'uninstall',$UserRoot)
