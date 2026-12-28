; Builds Hospital-System-Setup.exe. Run windows/build.sh, which passes STAGE, SIDE, OUT and VERSION.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh
!include WinVer.nsh
!include Sections.nsh
!define NAME "Hospital System"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HospitalSystem"
!define NODE '"$INSTDIR\node.exe" --disable-warning=ExperimentalWarning "$INSTDIR\app\windows\setup.ts"'

Name "${NAME}"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\${NAME}"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
ManifestDPIAware true
BrandingText "Powered by Pizza Technologies, pizzatechnologies.dpdns.org"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey CompanyName "Pizza Technologies"
VIAddVersionKey FileDescription "${NAME} installer"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Pizza Technologies"

Var Port
Var Code
Var Lan
Var Told

!define MUI_ICON "${STAGE}\icon.ico"
!define MUI_UNICON "${STAGE}\icon.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDE}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${SIDE}"
!define MUI_COMPONENTSPAGE_SMALLDESC
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install the hospital system"
!define MUI_WELCOMEPAGE_TEXT "Install this on one computer that stays on, such as the one in the office. Staff then open the hospital system in a browser, on this computer or on any other computer, tablet or phone in the building.$\r$\n$\r$\nEverything it needs is included. Nothing is downloaded.$\r$\n$\r$\nIf it is already installed, this updates it and keeps all records."
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_HEADER_TEXT "What to install"
!define MUI_PAGE_HEADER_SUBTEXT "Most hospitals keep both."
!define MUI_COMPONENTSPAGE_TEXT_TOP "Point at a line to see what it does."
!define MUI_COMPONENTSPAGE_TEXT_COMPLIST " "
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_PRE Tell
!define MUI_FINISHPAGE_TITLE "The hospital system is installed"
!define MUI_FINISHPAGE_TEXT "$Told"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open the hospital system now"
!define MUI_FINISHPAGE_RUN_FUNCTION Open
!define MUI_FINISHPAGE_LINK "Powered by Pizza Technologies"
!define MUI_FINISHPAGE_LINK_LOCATION "https://pizzatechnologies.dpdns.org"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "This needs 64-bit Windows 10 or newer." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  SetRegView 64
  SetShellVarContext all
FunctionEnd

Section "Hospital system" Main
  SectionIn RO
  ${If} ${FileExists} "$INSTDIR\app\windows\setup.ts"
    DetailPrint "Stopping the present version"
    nsExec::ExecToLog '${NODE} stop'
    Pop $0
    RMDir /r "$INSTDIR\app"
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\${NAME}"
  CreateShortcut "$SMPROGRAMS\${NAME}\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}\Look after the system.lnk" "$INSTDIR\tool.cmd" "" "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${NAME}\Try the demo.lnk" "$INSTDIR\demo.cmd" "" "$INSTDIR\icon.ico"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${NAME}.exe"

  WriteRegStr HKLM "${KEY}" DisplayName "${NAME}"
  WriteRegStr HKLM "${KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKLM "${KEY}" Publisher "Pizza Technologies"
  WriteRegStr HKLM "${KEY}" URLInfoAbout "https://pizzatechnologies.dpdns.org"
  WriteRegStr HKLM "${KEY}" DisplayIcon "$INSTDIR\icon.ico"
  WriteRegStr HKLM "${KEY}" InstallLocation "$INSTDIR"
  WriteRegStr HKLM "${KEY}" UninstallString '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${KEY}" QuietUninstallString '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKLM "${KEY}" NoModify 1
  WriteRegDWORD HKLM "${KEY}" NoRepair 1
SectionEnd

Section "Open it from other computers, tablets and phones" Network
SectionEnd

Section "-Start"
  InitPluginsDir
  StrCpy $1 ""
  ${If} ${SectionIsSelected} ${Network}
    StrCpy $1 "--network"
  ${EndIf}
  nsExec::ExecToLog '${NODE} install $1 --out "$PLUGINSDIR\out.ini"'
  Pop $0
  ReadINIStr $Port "$PLUGINSDIR\out.ini" system port
  ReadINIStr $Code "$PLUGINSDIR\out.ini" system code
  ReadINIStr $Lan "$PLUGINSDIR\out.ini" system lan
  ${If} $0 != 0
    SetErrorLevel 2
    SetDetailsView show
    MessageBox MB_ICONEXCLAMATION "The hospital system is installed but did not start. Restart this computer and open it from the start menu. If it still does not open, the reason is in:$\r$\n$\r$\n$APPDATA\${NAME}\logs\hospital.log" /SD IDOK
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${Main} "Runs whenever this computer is on, with its own database and a backup every day."
  !insertmacro MUI_DESCRIPTION_TEXT ${Network} "Lets computers, tablets and phones on the hospital's own network open it. Windows keeps it closed to public networks."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function Tell
  ; Only a few lines fit here, so the code comes first
  StrCpy $Told ""
  ${If} $Code != ""
    StrCpy $Told "Setup code, asked for once:  $Code$\r$\n"
  ${EndIf}
  StrCpy $Told "$Told$\r$\nOn this computer, use the desktop icon."
  ${If} $Lan != ""
    StrCpy $Told "$Told$\r$\nOn other devices in the building, open $Lan"
  ${EndIf}
FunctionEnd
Function Open
  ; Through Explorer, so that the browser does not run as administrator
  Exec '"$WINDIR\explorer.exe" "http://localhost:$Port"'
FunctionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext all
FunctionEnd
Section Uninstall
  nsExec::ExecToLog '${NODE} remove'
  Pop $0
  RMDir /r "$SMPROGRAMS\${NAME}"
  Delete "$DESKTOP\${NAME}.lnk"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\pgsql"
  RMDir /r "$INSTDIR\licences"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\*.cmd"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\address.ini"
  Delete "$INSTDIR\${NAME}.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${KEY}"
  MessageBox MB_ICONINFORMATION "The program is removed. Patient records, settings and backups were kept, in:$\r$\n$\r$\n$APPDATA\${NAME}" /SD IDOK
SectionEnd
