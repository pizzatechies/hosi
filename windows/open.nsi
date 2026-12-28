; The desktop icon: waits until the hospital system answers, then opens it in the browser.
Unicode true
!include LogicLib.nsh
Name "Hospital System"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
ManifestDPIAware true
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "Hospital System"
VIAddVersionKey CompanyName "Pizza Technologies"
VIAddVersionKey FileDescription "Hospital System"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Pizza Technologies"
Section
  ReadINIStr $1 "$EXEDIR\address.ini" system port
  ${If} $1 == ""
    StrCpy $1 3000
  ${EndIf}
  Banner::show /set 76 "Opening the hospital system" "One moment"
  nsExec::Exec '"$EXEDIR\node.exe" --disable-warning=ExperimentalWarning "$EXEDIR\app\windows\setup.ts" wait 60 $1'
  Pop $0
  Banner::destroy
  ${If} $0 == 0
    ExecShell open "http://localhost:$1"
  ${Else}
    MessageBox MB_ICONEXCLAMATION "The hospital system is not running on this computer.$\r$\n$\r$\nRestart the computer. If that does not help, the person who looks after it can choose 'Look after the system' in the start menu." /SD IDOK
    SetErrorLevel 1
  ${EndIf}
SectionEnd
