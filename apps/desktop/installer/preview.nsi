; Isolated UI harness: no registry writes, shortcuts, app install or user-data access.
Unicode true
Name "Urchin Installer UI Preview"
!ifdef PREVIEW_DETAILS
  OutFile "bin\installer-preview-details.exe"
!else ifdef PREVIEW_FAST
  OutFile "bin\installer-preview-fast.exe"
!else
  OutFile "bin\installer-preview.exe"
!endif
RequestExecutionLevel user
!define BUILD_RESOURCES_DIR ".."
!include "installer.nsh"
!include "MUI2.nsh"
!include "LogicLib.nsh"
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro customHeader
Section
  SetDetailsPrint none
  !insertmacro customFiles_x64
  !ifdef PREVIEW_DETAILS
    SendMessage $mui.InstFilesPage.ProgressBar 0x406 0 100
    SendMessage $mui.InstFilesPage.ProgressBar 0x402 45 0
    DetailPrint "正在释放: C:\Program Files\Urchin Browser\resources\app.asar.unpacked\node_modules\@deepseek-ai\office-and-browser-workspace-components\runtime\assets\language-resources\installer-preview-only-long-filename-for-horizontal-scrolling-verification.json（仅演示，不写文件）"
    Sleep 90000
  !else
  ; Exercise resets, range changes and steady advancement while the UI timer runs.
  StrCpy $0 0
  SendMessage $mui.InstFilesPage.ProgressBar 0x406 0 100
  ${DoWhile} $0 < 100
    SendMessage $mui.InstFilesPage.ProgressBar 0x402 $0 0
    DetailPrint "正在安装演示组件：$0 / 100（仅演示，无文件写入）"
    !ifdef PREVIEW_FAST
      Sleep 50
    !else
      Sleep 3500
    !endif
    IntOp $0 $0 + 1
    ${If} $0 == 60
      SendMessage $mui.InstFilesPage.ProgressBar 0x402 0 0
      Sleep 1000
    ${EndIf}
  ${Loop}
  !endif
  !insertmacro customInstall
SectionEnd
