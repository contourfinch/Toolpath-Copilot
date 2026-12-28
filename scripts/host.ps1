$ErrorActionPreference = 'Stop'
$Checkout = Split-Path -Parent $PSScriptRoot

function Get-MakeraRegistration([string]$Account) {
    $file = Join-Path $Account '.toolpath-copilot\install.json'
    if (Test-Path -LiteralPath $file) {
        $info = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($info.kind -ne 'toolpath-copilot-install-v1') { throw "Unrecognized record at $file" }
        return $info
    }
}
function Invoke-MakeraProcess([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}
function Find-MakeraStudio([string]$Provided) {
    if ($Provided) { return (Resolve-Path -LiteralPath $Provided).Path }
    $dirs = @("$env:ProgramFiles\Makera Studio","$env:ProgramFiles\Makera\Makera Studio","$env:LOCALAPPDATA\Programs\Makera Studio")
    $keys = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
    $dirs += Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Makera*Studio*' } | Select-Object -ExpandProperty InstallLocation -ErrorAction SilentlyContinue
    foreach ($dir in $dirs) {
        if ($dir -and (Test-Path -LiteralPath "$dir\MakeraStudio.exe" -PathType Leaf)) { return "$dir\MakeraStudio.exe" }
    }
    throw 'Supply -Studio with the supported MakeraStudio.exe path. See INSTALL.md.'
}
function Test-MakeraHost([switch]$Bootstrap) {
    if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem) { throw 'Toolpath Copilot requires 64-bit Windows.' }
    $packages = [ordered]@{'git.exe'='Git.Git';'node.exe'='OpenJS.NodeJS.LTS';'python.exe'='Python.Python.3.13'}
    foreach ($item in $packages.GetEnumerator()) {
        $cmd = Get-Command $item.Key -ErrorAction SilentlyContinue
        $ready = $cmd -and $cmd.Source -notlike '*\Microsoft\WindowsApps\python.exe'
        if ($ready -and $item.Key -eq 'node.exe') {
            & $cmd.Source -e "const [m,n]=process.versions.node.split('.').map(Number);process.exit(m>24||(m===24&&n>=20)?0:1)"
            $ready = ($LASTEXITCODE -eq 0) -and [bool](Get-Command npm.cmd -ErrorAction SilentlyContinue)
        }
        if ($ready -and $item.Key -eq 'python.exe') {
            & $cmd.Source -c 'import sys;sys.exit(sys.version_info < (3,11))'
            $ready = $LASTEXITCODE -eq 0
        }
        if ($ready) { continue }
        if (!$Bootstrap) { throw "Missing or outdated $($item.Key). Install $($item.Value) or use install.ps1 -Bootstrap." }
        Invoke-MakeraProcess 'winget.exe' @('install','--exact','--source','winget','--id',$item.Value)
        $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + $env:Path
    }
}
function Invoke-MakeraWithEnvironment([string]$StudioPath,[scriptblock]$Body) {
    $exe = $env:MAKERA_STUDIO_EXE
    $py = $env:MAKERA_PYTHON
    try {
        $env:MAKERA_STUDIO_EXE = $StudioPath
        $env:MAKERA_PYTHON = $null
        & $Body
    } finally { $env:MAKERA_STUDIO_EXE=$exe; $env:MAKERA_PYTHON=$py }
}
