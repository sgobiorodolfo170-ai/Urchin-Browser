; Hooks only: electron-builder retains ownership of installation/update/uninstall.
!define URCHIN_INSTALLER_DIR "${__FILEDIR__}"
!ifndef BUILD_UNINSTALLER
  !addplugindir /x86-unicode "${URCHIN_INSTALLER_DIR}\bin"
  Function .onGUIEnd
    UrchinInstaller::Stop /NOUNLOAD
  FunctionEnd

  !macro customPageAfterChangeDir
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW UrchinShow
    !define MUI_PAGE_CUSTOMFUNCTION_LEAVE UrchinLeave
  !macroend

  Function UrchinShow
    InitPluginsDir
    CreateDirectory "$PLUGINSDIR\urchin-art"
    ; 左上角品牌图标：由 scripts/build-installer-ui.ps1 从主图标缩放生成（128×128）。
    File /oname=$PLUGINSDIR\urchin-art\brand-icon.png "${URCHIN_INSTALLER_DIR}\bin\brand-icon.png"
    ; 16 张真实功能截图，与 slides.h 的页序一一对应（UrchinInstaller.cpp 的 artFiles）。
    File /oname=$PLUGINSDIR\urchin-art\01-home.png "${URCHIN_INSTALLER_DIR}\shots\01-home.png"
    File /oname=$PLUGINSDIR\urchin-art\02-erya.png "${URCHIN_INSTALLER_DIR}\shots\02-erya.png"
    File /oname=$PLUGINSDIR\urchin-art\03-settings-ai.png "${URCHIN_INSTALLER_DIR}\shots\03-settings-ai.png"
    File /oname=$PLUGINSDIR\urchin-art\04-read.png "${URCHIN_INSTALLER_DIR}\shots\04-read.png"
    File /oname=$PLUGINSDIR\urchin-art\05-workspaces.png "${URCHIN_INSTALLER_DIR}\shots\05-workspaces.png"
    File /oname=$PLUGINSDIR\urchin-art\06-split.png "${URCHIN_INSTALLER_DIR}\shots\06-split.png"
    File /oname=$PLUGINSDIR\urchin-art\07-tabs.png "${URCHIN_INSTALLER_DIR}\shots\07-tabs.png"
    File /oname=$PLUGINSDIR\urchin-art\08-clipper.png "${URCHIN_INSTALLER_DIR}\shots\08-clipper.png"
    File /oname=$PLUGINSDIR\urchin-art\09-office-home.png "${URCHIN_INSTALLER_DIR}\shots\09-office-home.png"
    File /oname=$PLUGINSDIR\urchin-art\10-markdown.png "${URCHIN_INSTALLER_DIR}\shots\10-markdown.png"
    File /oname=$PLUGINSDIR\urchin-art\11-docs.png "${URCHIN_INSTALLER_DIR}\shots\11-docs.png"
    File /oname=$PLUGINSDIR\urchin-art\12-bookmarks.png "${URCHIN_INSTALLER_DIR}\shots\12-bookmarks.png"
    File /oname=$PLUGINSDIR\urchin-art\13-notes.png "${URCHIN_INSTALLER_DIR}\shots\13-notes.png"
    File /oname=$PLUGINSDIR\urchin-art\14-devtools.png "${URCHIN_INSTALLER_DIR}\shots\14-devtools.png"
    File /oname=$PLUGINSDIR\urchin-art\15-downloads.png "${URCHIN_INSTALLER_DIR}\shots\15-downloads.png"
    File /oname=$PLUGINSDIR\urchin-art\16-about.png "${URCHIN_INSTALLER_DIR}\shots\16-about.png"
    UrchinInstaller::Start /NOUNLOAD "$PLUGINSDIR\urchin-art"
    SetDetailsView show
  FunctionEnd

  Function UrchinLeave
    UrchinInstaller::Stop /NOUNLOAD
  FunctionEnd

  !macro customFiles_x64
    SetDetailsPrint both
    DetailPrint "正在释放浏览器、AI 与办公组件；大量文件写入可能需要数分钟…"
    UrchinInstaller::Phase /NOUNLOAD "正在释放文件并安装组件，请保持安装器打开…"
  !macroend

  !macro customInstall
    DetailPrint "文件安装、快捷方式与注册信息已完成。"
    UrchinInstaller::Complete /NOUNLOAD
  !macroend
!endif

!macro customHeader
  ShowInstDetails show
!macroend
