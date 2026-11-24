$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path $PSScriptRoot -Parent
$sourceDir = Join-Path $taskRoot 'apps/desktop/installer'
$outputDir = Join-Path $sourceDir 'bin'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if (!(Test-Path -LiteralPath $vswhere)) { throw 'Installer UI requires Visual Studio C++ build tools (x86).' }
$vsPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vsPath) { throw 'Install the Visual Studio Desktop development with C++ workload.' }
$vcvars = Join-Path $vsPath 'VC/Auxiliary/Build/vcvars32.bat'
New-Item -ItemType Directory -Force $outputDir | Out-Null
# One cmd process keeps the compiler environment; paths are quoted, never interpreted as commands.
$buildScript = Join-Path $outputDir 'compile.cmd'
@"
@echo off
call "$vcvars" >nul
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /utf-8 /W4 /WX /MT /O2 /LD /EHsc "$sourceDir/UrchinInstaller.cpp" /Fo"$outputDir/UrchinInstaller.obj" /link /OUT:"$outputDir/UrchinInstaller.dll" /IMPLIB:"$outputDir/UrchinInstaller.lib" /MACHINE:X86
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /utf-8 /W4 /WX /MT /O2 /EHsc "$sourceDir/progress-test.cpp" /Fo"$outputDir/progress-test.obj" /Fe:"$outputDir/progress-test.exe"
if errorlevel 1 exit /b 1
"$outputDir/progress-test.exe"
"@ | Set-Content -LiteralPath $buildScript -Encoding utf8
& $env:ComSpec /d /c $buildScript
if ($LASTEXITCODE -ne 0) { throw "Installer UI build or progress checks failed ($LASTEXITCODE)." }
