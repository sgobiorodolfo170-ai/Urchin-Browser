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

# Brand icon for the panel top-left corner. The renderer ball icon is ~359 KB;
# embedding it raw into the installer is wasteful, so downscale to 128x128 (~30 KB).
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads BOM-less .ps1 as
# ANSI/GBK; a UTF-8 CJK comment can swallow the following newline (GBK trail byte)
# and silently merge the next statement into the comment.
Add-Type -AssemblyName System.Drawing
$brandSrc = Join-Path $taskRoot 'apps/desktop/src/renderer/public/ball-icon.png'
if (!(Test-Path -LiteralPath $brandSrc)) { throw "Brand icon source missing: $brandSrc" }
$brandDst = Join-Path $outputDir 'brand-icon.png'
$source = [System.Drawing.Image]::FromFile($brandSrc)
$brand = New-Object System.Drawing.Bitmap(128, 128)
$brush = [System.Drawing.Graphics]::FromImage($brand)
$brush.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$brush.Clear([System.Drawing.Color]::Transparent)
$brush.DrawImage($source, 0, 0, 128, 128)
$brush.Dispose()
$brand.Save($brandDst, [System.Drawing.Imaging.ImageFormat]::Png)
$brand.Dispose()
$source.Dispose()
Write-Output "brand icon: $brandDst"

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
