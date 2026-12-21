[CmdletBinding()]
param([ValidateRange(1024,65535)][int]$Port=18772,[switch]$Idle)
$ErrorActionPreference='Stop'
$repository=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$python=Join-Path $repository 'project_support/environment/web_venv/Scripts/python.exe'
$library=Join-Path $repository 'project_support/build/front_tilt/bin/Release/aerodt_uam_pilot_front_tiltrotor.dll'
$flight=Join-Path $repository 'user_application/configs/physical_uam/front_tiltrotor_research.json'
$settings=Join-Path $repository 'data/workspace/front_tiltrotor_physical'
foreach($required in @($python,$library,$flight)) {
    if(-not(Test-Path -LiteralPath $required)){throw "Missing research prerequisite: $required"}
}
if(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $Port is occupied. Choose another -Port; its current owner is preserved."
}
$arguments=@('-m','user_application.apps.physical_uam','--flight',$flight,'--pilot-library',$library,
             '--console-workspace',$settings,'--port',"$Port",'--once')
if($Idle){$arguments+='--idle'}
Write-Host "Front tiltrotor research Physical: http://127.0.0.1:$Port"
Write-Host 'The existing Physical launcher and its settings are unchanged. Stop with Ctrl+C.'
Push-Location $repository
try { & $python @arguments; if($LASTEXITCODE -ne 0){throw "Physical exited with code $LASTEXITCODE"} }
finally { Pop-Location }
