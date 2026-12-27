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
  ; Register openmi:// custom URL protocol for Google/GitHub OAuth PKCE callbacks
  WriteRegStr HKCU "Software\Classes\openmi" "" "URL:Openmi Protocol"
  WriteRegStr HKCU "Software\Classes\openmi" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\openmi\DefaultIcon" "" "$INSTDIR\Openmi.exe,0"
  WriteRegStr HKCU "Software\Classes\openmi\shell\open\command" "" '"$INSTDIR\Openmi.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Directory\shell\OpenmiDesktop"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\OpenmiDesktop"
  DeleteRegKey HKCU "Software\Classes\openmi"
!macroend
