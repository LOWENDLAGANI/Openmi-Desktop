; Optional Windows File Explorer "Open with Openmi" context menu integration
!macro customInstall
  ; Right-click on a folder
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenmiDesktop" "" "Open with Openmi"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenmiDesktop" "Icon" "$INSTDIR\Openmi.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\shell\OpenmiDesktop\command" "" '"$INSTDIR\Openmi.exe" "%1"'

  ; Right-click inside a folder background
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenmiDesktop" "" "Open with Openmi"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenmiDesktop" "Icon" "$INSTDIR\Openmi.exe,0"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\OpenmiDesktop\command" "" '"$INSTDIR\Openmi.exe" "%V"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenmiDesktop"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenmiDesktop"
!macroend
