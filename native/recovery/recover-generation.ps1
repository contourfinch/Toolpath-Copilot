# Called synchronously by the MCP owning the failed generation, never by an idle-worker probe.
param([Parameter(Mandatory)][string]$Executable,[Parameter(Mandatory)][string]$AuditDirectory)
$ErrorActionPreference='Stop'
. "$PSScriptRoot/recover-local-desktop.ps1" -AuditDirectory $AuditDirectory
$pin='976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae'
$source=Join-Path $env:APPDATA 'MakeraStudio\temp\autosave'
$session=(Get-Process -Id $PID).SessionId
$receipt=Join-Path $AuditDirectory 'restart.json'

function Start-OwnedDesktop {
    if($session -eq 0 -or (Get-Process MakeraStudio -ErrorAction SilentlyContinue)){throw 'Expected an empty interactive Studio desktop'}
    if((Get-FileHash -LiteralPath $Executable).Hash -ne $pin){throw 'Unsupported Studio executable'}
    $process=Start-Process -FilePath $Executable -WorkingDirectory (Split-Path $Executable -Parent) -PassThru
    $null=$process.WaitForInputIdle(45000)
    return $process
}

function Assert-Ownership($Process) {
    $all=@(Get-Process MakeraStudio -ErrorAction SilentlyContinue)
    if($Process.HasExited -or $all.Count -ne 1 -or $all[0].Id -ne $Process.Id -or $all[0].SessionId -ne $session -or
       $all[0].Path -ne $Executable -or (Get-FileHash -LiteralPath $all[0].Path).Hash -ne $pin){throw 'Studio ownership changed'}
}

function Wait-OwnedDesktop($Process,$Audit) {
    $deadline=[datetime]::UtcNow.AddSeconds(22)
    while([datetime]::UtcNow -lt $deadline){
        if($Process.HasExited){return}
        $dialog=[StudioRecoveryDialog]::Find($Process.Id)
        if($dialog -ne [IntPtr]::Zero){
            Assert-Ownership $Process
            if($Audit.action -ne 'launched'){throw 'Repeated recovery prompt; inspect preserved files'}
            $digest=[StudioRecoveryDialog]::Capture($dialog,"$AuditDirectory/prompt.png")
            if($digest -ne $expected -and $digest -ne 'unrecognized_dimensions'){
                $digest=[StudioRecoveryDialog]::CaptureVisible($Process.Id,$dialog,"$AuditDirectory/prompt-visible.png")
            }
            $Audit.dialog_sha256=$digest
            if($digest -ne $expected){throw 'Unrecognized Studio recovery prompt; no button selected'}
            $Audit.autosave=@(Save-NativeAutosave $source $AuditDirectory)
            $Audit|ConvertTo-Json -Depth 5|Set-Content $receipt -Encoding UTF8
            Assert-Ownership $Process
            if(![StudioRecoveryDialog]::ChooseYes($Process.Id,$dialog)){throw 'Recovery prompt changed'}
            $Audit.action='accepted_auto_save'
            $deadline=[datetime]::UtcNow.AddSeconds(40)
            while(!$Process.HasExited -and [StudioRecoveryDialog]::Find($Process.Id) -ne [IntPtr]::Zero){
                if([datetime]::UtcNow -gt $deadline){throw 'Recovery question still open'}
                Start-Sleep -Milliseconds 400
            }
            if(!$Process.HasExited){$null=$Process.WaitForExit(12000)}
            return
        }
        Start-Sleep -Milliseconds 400
    }
}

if(!(Test-Path -LiteralPath "$AuditDirectory/interruption.json") -or (Test-Path -LiteralPath $receipt)){throw 'Expected new checkpoint recovery evidence'}
Add-Type -Path "$PSScriptRoot/StudioRecoveryDialog.cs" -ReferencedAssemblies System.Drawing
$audit=@{action='launched';timestamp=[datetime]::UtcNow.ToString('o')}
try{
    $app=Start-OwnedDesktop
    $audit.pid=$app.Id
    Wait-OwnedDesktop $app $audit
    if($app.HasExited -and $audit.action -eq 'accepted_auto_save'){
        $audit.failed_restore_exit_code=$app.ExitCode
        throw 'Studio exited during autosave restoration. Preserve the files and stop for review.'
    }
    Assert-Ownership $app
    $audit|ConvertTo-Json -Depth 5 -Compress
}catch{
    $audit.error=$_.Exception.Message
    throw
}finally{
    $audit|ConvertTo-Json -Depth 5|Set-Content $receipt -Encoding UTF8
}
