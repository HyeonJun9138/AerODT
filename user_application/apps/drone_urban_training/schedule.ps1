param(
    [Parameter(Mandatory=$true)][datetime]$At,
    [string]$TaskName,
    [switch]$NativeDetail,
    [switch]$Campus
)
$ErrorActionPreference = 'Stop'
if (([int][bool]$NativeDetail + [int][bool]$Campus) -gt 1) {throw 'Select one training job.'}
if (!$TaskName) { $TaskName = if ($Campus) {'AeroDT-Campus-Camera-Training'} elseif ($NativeDetail) {'AeroDT-Native-Bird-Training'} else {'AeroDT-Urban-Drone-Training'} }
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$python = Join-Path $repo 'project_support/environment/urban_training/Scripts/pythonw.exe'
if (!(Test-Path -LiteralPath $python)) { throw 'Install the urban training environment first.' }
if ($At -le (Get-Date)) { throw 'Select a future local start time.' }
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$entry = if ($Campus) {'user_application.apps.drone_urban_training.campus'} elseif ($NativeDetail) {'user_application.apps.drone_urban_training.detail'} else {'user_application.apps.drone_urban_training'}
if ($existing -and ($existing.State -eq 'Running' -or $existing.Actions[0].Execute -ne $python -or $existing.Actions[0].Arguments -ne "-m $entry" -or $existing.Actions[0].WorkingDirectory -ne $repo)) {
    throw 'An active or unrelated task owns this name.'
}
$action = New-ScheduledTaskAction -Execute $python -Argument "-m $entry" -WorkingDirectory $repo
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6)
$trigger = New-ScheduledTaskTrigger -Once -At $At
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
$directory = Join-Path $repo 'data/workspace/models/drone_urban'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$record = [ordered]@{task=$TaskName;start_at=$At.ToString('o');timezone=(Get-TimeZone).Id}
$file = if ($Campus) {'campus_schedule.json'} elseif ($NativeDetail) {'detail_schedule.json'} else {'schedule.json'}
$temp = Join-Path $directory ($file+'.tmp')
[IO.File]::WriteAllText($temp, ($record | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $temp -Destination (Join-Path $directory $file) -Force
Get-ScheduledTaskInfo -TaskName $TaskName | Select-Object NextRunTime,LastTaskResult

