[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$vswhere = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) "Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path -LiteralPath $vswhere)) { throw "Visual Studio Installer is missing." }
$vsDevCmd = & $vswhere -latest -prerelease -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -find "Common7\Tools\VsDevCmd.bat" | Select-Object -First 1
if (-not $vsDevCmd) { throw "Visual Studio C++ developer environment not found." }

$buildCommand = "set VSLANG=1033 && call `"$vsDevCmd`" -arch=x64 -host_arch=x64 && " +
    "cmake --fresh --preset windows-debug && " +
    # MSVC /showIncludes may stay localized on non-English installations, which
    # can prevent Ninja from noticing header changes. This small V1 build uses a
    # clean rebuild so stale ABI objects cannot survive a contract change.
    "cmake --build --preset windows-debug --clean-first && " +
    "ctest --preset windows-debug"
Push-Location -LiteralPath $root
try { & cmd.exe /d /s /c $buildCommand } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw "AeroDT C++ configure/build/test failed" }

$python = Join-Path $root "data\workspace\environment\web_venv\Scripts\python.exe"
& $python (Join-Path $root "tests\integration\test_architecture.py")
if ($LASTEXITCODE -ne 0) { throw "Architecture integration test failed" }
