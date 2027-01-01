; Up to 2.0.x this app was built with Electron, and had its own installer and
; folder. Its updater downloads this installer like any other update and runs it
; with "/S --updated --force-run", so replacing it has to work unattended.
!define ELECTRON_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\8b2e458c-f530-5cb0-98c6-17174d18bc88"

!macro NSIS_HOOK_PREINSTALL
  ; `claude-rpc serve` runs from this folder, and Windows can't replace a program in use.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\bin\claude-rpc.exe" "${PRODUCTNAME}"

  ReadRegStr $R0 HKCU "${ELECTRON_KEY}" "UninstallString"
  ReadRegStr $R1 HKCU "Software\8b2e458c-f530-5cb0-98c6-17174d18bc88" "InstallLocation"
  ${If} $R0 != ""
  ${AndIf} $R1 != ""
    DetailPrint "Removing the previous version"
    ; "_?=" makes the old uninstaller wait until it is done, but then it can't
    ; delete itself. RMDir only removes the folder if nothing else is in it.
    ExecWait '"$R1\Uninstall ${PRODUCTNAME}.exe" /S /currentuser _?=$R1'
    Delete "$R1\Uninstall ${PRODUCTNAME}.exe"
    RMDir "$R1"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; The Electron updater's way of asking for the app to be started again.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R1
  ${IfNot} ${Errors}
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
  ClearErrors
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\bin\claude-rpc.exe" "${PRODUCTNAME}"
!macroend
