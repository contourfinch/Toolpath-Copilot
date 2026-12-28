param([string]$UserRoot=$HOME)
. "$PSScriptRoot\scripts\host.ps1"
$info=Get-MakeraRegistration $UserRoot
if (!$info -or $info.repo -ne $Checkout) { throw 'Update from the registered checkout.' }
$dirty = git -C $Checkout status --porcelain
if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'Preserve local changes and resolve the working tree before updating.' }
$previous = git -C $Checkout rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'No installed revision' }
$active = @($info.skills.psobject.Properties.Name)
$target = if ($active.Count -gt 1) { 'Both' } else { $active[0] }
Write-Host "Previous revision $previous"
Invoke-MakeraProcess 'git.exe' @('-C',$Checkout,'pull','--ff-only')
& "$Checkout\install.ps1" -Studio $info.studio -UserRoot $UserRoot -Harness $target -Repair
Write-Host 'Refresh existing projects individually with project.ps1 -Project <folder> -Refresh.'
