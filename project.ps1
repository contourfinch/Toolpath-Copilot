[CmdletBinding(DefaultParameterSetName='New')]
param([Parameter(Mandatory,ParameterSetName='New')][string]$Step,
      [Parameter(ParameterSetName='New')][string]$Brief,
      [Parameter(ParameterSetName='New')][Parameter(Mandatory,ParameterSetName='Refresh')][string]$Project,
      [Parameter(Mandatory,ParameterSetName='Refresh')][switch]$Refresh,
      [string]$UserRoot=$HOME)
. "$PSScriptRoot\scripts\host.ps1"
$info=Get-MakeraRegistration $UserRoot
if (!$info -or $info.repo -ne $Checkout) { throw 'Run install.ps1 from this checkout.' }
if (!$Refresh) {
    $Step=(Resolve-Path -LiteralPath $Step).Path
    if (!$Project) { $Project=Join-Path $UserRoot ('Documents\CAM Projects\'+[IO.Path]::GetFileNameWithoutExtension($Step)) }
    $original=Join-Path $Project 'input\model.step'
    if (Test-Path -LiteralPath $original -PathType Leaf) {
        if ($Brief -or ((Get-FileHash -LiteralPath $original).Hash -ne (Get-FileHash -LiteralPath $Step).Hash)) {
            throw 'The target contains another input or brief. Use a new -Project folder or explicitly resume the existing job.'
        }
        $Refresh=$true
    }
}
$launch=@("$Checkout\scripts\new-cam-project.mjs",$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Project))
if ($Refresh) { $launch+='--refresh' }
else {
    $launch+=$Step
    if ($Brief) { $launch+=(Resolve-Path -LiteralPath $Brief).Path }
}
Invoke-MakeraWithEnvironment $info.studio { Invoke-MakeraProcess 'node.exe' $launch }
