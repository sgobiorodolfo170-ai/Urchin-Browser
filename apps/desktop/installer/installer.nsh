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
    File /oname=$PLUGINSDIR\urchin-art\onboarding.png "${URCHIN_INSTALLER_DIR}\onboarding.png"
    File /oname=$PLUGINSDIR\urchin-art\ai-reading.png "${URCHIN_INSTALLER_DIR}\ai-reading.png"
    File /oname=$PLUGINSDIR\urchin-art\workspace.png "${URCHIN_INSTALLER_DIR}\workspace.png"
    File /oname=$PLUGINSDIR\urchin-art\office.png "${URCHIN_INSTALLER_DIR}\office.png"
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
