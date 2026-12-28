param([Parameter(Mandatory)][string]$AuditDirectory,[int]$TimeoutMinutes=12)
$ErrorActionPreference='Stop'
$root='C:\MakeraWorker'
$expected='fb3c9bb3e8c0db8487f138e8ee689cb4c4763144f6c111a7d2fe0fae0553221c'

function main {
    Add-Type -Path "$PSScriptRoot/StudioRecoveryDialog.cs" -ReferencedAssemblies System.Drawing
    $deadline=[DateTime]::UtcNow.AddMinutes($TimeoutMinutes)
    do {
        if (!(Test-IdleStartup)) { return }
        $process=@(Get-Process MakeraStudio -ErrorAction SilentlyContinue)
        if ($process.Count -eq 1 -and $process[0].SessionId -eq (Get-Process -Id $PID).SessionId -and $process[0].Path -eq "$root\Studio\MakeraStudio.exe") {
            $dialog=[StudioRecoveryDialog]::Find($process[0].Id)
            if ($dialog -ne [IntPtr]::Zero) {
                Restore-RecognizedDialog $process[0] $dialog
                return
            }
        }
        Start-Sleep -Seconds 5
    } while ([DateTime]::UtcNow -lt $deadline)
}

function Test-IdleStartup {
    if ((Get-ScheduledTask MakeraEval).State -in @('Running','Queued')) { return $false }
    $current="$root/current-job.json"
    if (!(Test-Path -LiteralPath $current)) { return $true }
    $job=Get-Content -LiteralPath $current -Raw|ConvertFrom-Json
    if ($job.id -notmatch '^[a-f0-9]{32}$') { return $false }
    $status="$root/jobs/$($job.id)/status.json"
    if (!(Test-Path -LiteralPath $status)) { return $false }
    $prior=Get-Content -LiteralPath $status -Raw|ConvertFrom-Json
    return $prior.job_id -eq $job.id -and $prior.state -in @('finished','failed')
}

function Restore-RecognizedDialog($Studio,[IntPtr]$Dialog) {
    if ((Get-FileHash -LiteralPath $Studio.Path).Hash -ne '976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae') { throw 'Unrecognized Studio executable' }
    for ($sample=1; $sample -le 3; $sample++) {
        if (!(Test-IdleStartup) -or [StudioRecoveryDialog]::Find($Studio.Id) -ne $Dialog) { return }
        $digest=[StudioRecoveryDialog]::Capture($Dialog,"$AuditDirectory/before-$sample.png")
        if ($digest -eq 'unrecognized_dimensions' -or $digest -eq $expected) { break }
        $digest=[StudioRecoveryDialog]::CaptureVisible($Studio.Id,$Dialog,"$AuditDirectory/visible-$sample.png")
        if ($digest -eq $expected -or $sample -eq 3) { break }
        Start-Sleep -Seconds 4
    }
    $audit=@{pid=$Studio.Id;window=$Dialog.ToInt64();observed_at=[DateTime]::UtcNow.ToString('o');dialog_sha256=$digest;action='inspection_only'}
    if (Test-Path -LiteralPath "$root/current-job.json") { $audit.prior_job_id=(Get-Content "$root/current-job.json" -Raw|ConvertFrom-Json).id }
    $file="$AuditDirectory/recovery.json"
    $audit|ConvertTo-Json|Set-Content $file -Encoding UTF8
    if ($digest -ne $expected) { return }
    try { $lock=[IO.File]::Open("$root/dispatch.lock",'OpenOrCreate','ReadWrite','None') }
    catch [IO.IOException] { return }
    try {
        if (!(Test-IdleStartup) -or $Studio.HasExited) { return }
        $audit.autosave=@(Save-NativeAutosave "$env:APPDATA/MakeraStudio/temp/autosave" $AuditDirectory)
        $audit|ConvertTo-Json -Depth 4|Set-Content $file -Encoding UTF8
        if (!([StudioRecoveryDialog]::ChooseYes($Studio.Id,$Dialog))) { return }
    } finally { $lock.Dispose() }
    $audit.action='requested_restore'
    $deadline=[DateTime]::UtcNow.AddSeconds(40)
    do { Start-Sleep -Seconds 1 } while ([StudioRecoveryDialog]::Find($Studio.Id) -eq $Dialog -and [DateTime]::UtcNow -lt $deadline)
    $audit.dismissed=([StudioRecoveryDialog]::Find($Studio.Id) -ne $Dialog)
    if($audit.dismissed){$audit.action='accepted_auto_save'}
    $audit.studio_alive_at_check=!$Studio.HasExited
    $audit.checked_at=[DateTime]::UtcNow.ToString('o')
    $audit|ConvertTo-Json -Depth 4|Set-Content $file -Encoding UTF8
}

function Save-NativeAutosave([string]$Source,[string]$Directory) {
    foreach($name in @('temp_makera.bin','temp_makera.prj')){
        $path=Join-Path $Source $name
        $saved=Join-Path $Directory $name
        $file=Get-Item -LiteralPath $path
        if($file.Length -le 0 -or $file.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unrecognized native autosave component'}
        $hash=(Get-FileHash -LiteralPath $path).Hash
        Copy-Item -LiteralPath $path -Destination $saved
        if((Get-FileHash -LiteralPath $saved).Hash -ne $hash -or (Get-FileHash -LiteralPath $path).Hash -ne $hash){throw 'Native autosave changed while preserving it'}
        @{name=$name;bytes=$file.Length;sha256=$hash}
    }
}

function Move-UnchangedFailedAutosave($Record,[string]$Directory,[string]$Source) {
    $files=@($Record.autosave)
    if ($files.Count -ne 2 -or ($files.name|Sort-Object) -join ',' -ne 'temp_makera.bin,temp_makera.prj') { return $false }
    $keep=Join-Path $Directory 'after-failed-restore'
    foreach($part in $files){
        $saved=Join-Path $Directory $part.name
        $live=Join-Path $Source $part.name
        if(!(Test-Path -LiteralPath $saved) -or (Get-FileHash -LiteralPath $saved).Hash -ne $part.sha256){return $false}
        if(Test-Path -LiteralPath $live){
            $item=Get-Item -LiteralPath $live
            if($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or (Get-FileHash -LiteralPath $live).Hash -ne $part.sha256){return $false}
        }
    }
    New-Item -ItemType Directory -Force $keep|Out-Null
    foreach($part in $files){
        $live=[IO.Path]::GetFullPath((Join-Path $Source $part.name))
        $dest=[IO.Path]::GetFullPath((Join-Path $keep $part.name))
        if((Split-Path $live -Parent) -ne [IO.Path]::GetFullPath($Source) -or (Split-Path $dest -Parent) -ne [IO.Path]::GetFullPath($keep)){throw 'Invalid native autosave location'}
        if(Test-Path -LiteralPath $live){Move-Item -LiteralPath $live -Destination $dest}
        if((Test-Path -LiteralPath $dest) -and (Get-FileHash -LiteralPath $dest).Hash -ne $part.sha256){throw 'Retained autosave checksum mismatch'}
    }
    return $true
}

if($MyInvocation.InvocationName -ne '.'){
    try { main }
    catch {
        @{error=$_.Exception.Message;observed_at=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content "$AuditDirectory/error.json" -Encoding UTF8
        throw
    }
}
