import { execFile } from 'node:child_process';

const WINDOWS_CURSOR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UrchinCursor {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  public static bool Move(int x, int y) {
    SetProcessDPIAware();
    return SetCursorPos(x, y);
  }
}
'@
if (-not [UrchinCursor]::Move(__X__, __Y__)) { exit 1 }
`;

export function setWindowsCursorPosition(x: number, y: number): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const script = WINDOWS_CURSOR_SCRIPT.replace('__X__', String(x)).replace('__Y__', String(y));
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        script,
      ],
      { windowsHide: true, timeout: 2000, maxBuffer: 1024 },
      (error) => resolve(!error),
    );
  });
}
