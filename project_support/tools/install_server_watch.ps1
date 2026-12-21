# Registers the AeroDT server watch (server_watch.py) with Windows for the signed-in user: once at sign-in and
# every ten minutes after, and puts the owner's two switches on the desktop (AeroDT 서버 켜기, AeroDT 서버 끄기).
# Needs no administrator rights. Run it again after moving the folder; -Remove takes all of it out.
# This file is saved as UTF-8 with a byte order mark: Windows PowerShell 5.1 reads Korean in it no other way.
#
#   powershell -ExecutionPolicy Bypass -File project_support\tools\install_server_watch.ps1
#   powershell -ExecutionPolicy Bypass -File project_support\tools\install_server_watch.ps1 -Remove
[CmdletBinding()]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$name = 'AeroDT server watch'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$scripts = Join-Path $root 'project_support\environment\web_venv\Scripts'
$script = Join-Path $root 'project_support\tools\server_watch.py'
$icons = Join-Path $root 'project_support\tools\server_watch_icons'
$desktop = [Environment]::GetFolderPath('Desktop')
$switches = @(
    @{ File = 'AeroDT 서버 켜기.lnk'; Argument = '--on'; Icon = 'on.ico'; Text = 'AeroDT 서버 켜기' },
    @{ File = 'AeroDT 서버 끄기.lnk'; Argument = '--off'; Icon = 'off.ico'; Text = 'AeroDT 서버 끄기: 켜기를 할 때까지 꺼 둠' }
)

if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
        "removed: $name"
    } else { "not registered: $name" }
    foreach ($switch in $switches) {
        $link = Join-Path $desktop $switch.File
        if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Confirm:$false; "removed: $link" }
    }
    return
}
if (-not (Test-Path -LiteralPath (Join-Path $scripts 'pythonw.exe'))) { throw "web_venv is missing: $scripts" }
if (-not (Test-Path -LiteralPath $script)) { throw "server_watch.py is missing: $script" }

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
# pythonw has no console, so nothing flashes on the screen every ten minutes.
$action = New-ScheduledTaskAction -Execute (Join-Path $scripts 'pythonw.exe') -Argument ('"' + $script + '"') -WorkingDirectory $root
$atSignIn = New-ScheduledTaskTrigger -AtLogOn -User $user
# From today's midnight, every ten minutes, with no end.
$everyTen = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 10)
# A look ends in seconds, or in under three minutes when it starts the server; fifteen is a hung look.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $atSignIn, $everyTen -Settings $settings `
    -Principal $principal -Force `
    -Description 'AeroDT 서버(8766) 점검: 로그인할 때와 10분마다. 꺼져 있으면 업데이트 안내 화면을 띄우고 서버를 시작한다.' | Out-Null
$task = Get-ScheduledTask -TaskName $name
"registered: $name ($($task.State)), triggers: $($task.Triggers.Count)"

# The owner's switches. They open a small window that says what happened and closes by itself.
$shell = New-Object -ComObject WScript.Shell
foreach ($switch in $switches) {
    $link = $shell.CreateShortcut((Join-Path $desktop $switch.File))
    $link.TargetPath = Join-Path $scripts 'python.exe'
    $link.Arguments = '"' + $script + '" ' + $switch.Argument + ' --window'
    $link.WorkingDirectory = $root
    $link.IconLocation = (Join-Path $icons $switch.Icon) + ',0'
    $link.Description = $switch.Text
    $link.WindowStyle = 1
    $link.Save()
    "desktop: $($switch.File)"
}
