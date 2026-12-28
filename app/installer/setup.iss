; Installer of na-hook Studio. Built by app/build.ps1 -Installer, which passes AppVersion, Dist, Icon and WebView2.
#define AppName "na-hook Studio"
#define NodeFileVersion GetVersionNumbersString(Dist + "\runtime\node\node.exe")
#define VersionDir "{app}\runtime\versions\" + AppVersion

[Setup]
AppId={{6C0B7C0E-3E0B-4C43-9B0C-6E3B0B8C1D57}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=ngocanh0202
AppPublisherURL=https://github.com/ngocanh0202/na-hook
VersionInfoVersion={#NumericVersion}
DefaultDirName={autopf}\na-hook Studio
DisableProgramGroupPage=yes
DisableWelcomePage=yes
; For the current user only: no administrator needed, and agents' configs belong to the same user.
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
; The app holds this mutex while it is open. Agents may keep running: their files are set aside, see SetAside.
AppMutex=na-hook-studio
CloseApplications=no
; The app started from the last page would inherit this guard, and could not use uv's Python: its folder is a junction (os error 448).
RedirectionGuard=no
WizardStyle=modern dynamic
SetupIconFile={#Icon}
UninstallDisplayIcon={app}\app\NaHookStudio.exe
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes
OutputDir={#Dist}\installer
OutputBaseFilename=NaHookStudio-Setup-{#AppVersion}

[Languages]
Name: vi; MessagesFile: "compiler:Default.isl,Vietnamese.isl"

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
Type: filesandordirs; Name: "{app}\app"

[Files]
Source: "{#Dist}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Dist}\runtime\node\LICENSE"; DestDir: "{app}\runtime\node"; Flags: ignoreversion
Source: "{#Dist}\runtime\node\node.exe"; DestDir: "{app}\runtime\node"; Flags: ignoreversion; Check: NeedsNode; BeforeInstall: SetAside
Source: "{#Dist}\runtime\versions\{#AppVersion}\*"; DestDir: "{#VersionDir}"; Excludes: "*.node"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Dist}\runtime\versions\{#AppVersion}\*.node"; DestDir: "{#VersionDir}"; Flags: ignoreversion recursesubdirs; BeforeInstall: SetAside
Source: "{#Dist}\runtime\*.js"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "{#WebView2}"; DestName: "webview2.exe"; Flags: dontcopy

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\app\NaHookStudio.exe"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\app\NaHookStudio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\app\NaHookStudio.exe"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\app\NaHookStudio.exe"; Flags: nowait; Check: IsUpdate

[UninstallDelete]
; Everything the app made for itself. Projects and ~\.na-hook are not here and stay.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\runtime"
Type: dirifempty; Name: "{app}"
Type: filesandordirs; Name: "{localappdata}\na-hook-studio"

[Code]
var
  Aside, Originals: TStringList;

{ Started by the app itself, with /UPDATE=1: it is just closing, and the new one is opened afterwards. }
function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;

function InitializeSetup: Boolean;
var
  I: Integer;
begin
  { AppMutex is checked after this. The app may take a moment to stop what it runs. }
  if IsUpdate then
    for I := 1 to 300 do
      if CheckForMutexes('na-hook-studio') then Sleep(100) else Break;
  Aside := TStringList.Create;
  Originals := TStringList.Create;
  Result := True;
end;

function NeedsNode: Boolean;
var
  Version: String;
begin
  Result := not GetVersionNumbersString(ExpandConstant('{app}\runtime\node\node.exe'), Version) or (Version <> '{#NodeFileVersion}');
end;

{ An agent may be running the file about to be replaced. Windows allows renaming it; the app removes it later. }
procedure SetAside;
var
  FileName, Old: String;
  I: Integer;
begin
  FileName := ExpandConstant(CurrentFilename);
  { CurrentFilename of a wildcard entry is already complete; of a single file too. }
  if not FileExists(FileName) then Exit;
  I := 1;
  repeat
    Old := FileName + '.na-hook-old-' + IntToStr(I);
    I := I + 1;
  until not FileExists(Old);
  if RenameFile(FileName, Old) then
  begin
    Aside.Add(Old);
    Originals.Add(FileName);
  end;
end;

{ After an installation that stopped halfway, agents still need the files they had. }
procedure DeinitializeSetup;
var
  I: Integer;
begin
  if Aside = nil then Exit;
  for I := 0 to Aside.Count - 1 do
    if not FileExists(Originals[I]) then RenameFile(Aside[I], Originals[I])
    else DeleteFile(Aside[I]);   { stays when it is running }
end;

function HasWebView: Boolean;
var
  Version: String;
begin
  Result := (RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version)
      and (Version <> '') and (Version <> '0.0.0.0'))
    or (RegQueryStringValue(HKCU, 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version)
      and (Version <> '') and (Version <> '0.0.0.0'));
end;

procedure InstallWebView;
var
  Code: Integer;
begin
  if HasWebView then Exit;
  WizardForm.StatusLabel.Caption := CustomMessage('InstallingWebView');
  ExtractTemporaryFile('webview2.exe');
  Exec(ExpandConstant('{tmp}\webview2.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code);
  if not HasWebView then SuppressibleMsgBox(CustomMessage('WebViewFailed'), mbError, MB_OK, IDOK);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep <> ssPostInstall then Exit;
  { Last: from now on agents start the new version, which is complete. }
  if not SaveStringToFile(ExpandConstant('{app}\runtime\current.json'), '{"version":"{#AppVersion}"}', False) then
    RaiseException('current.json');
  InstallWebView;
end;

function RunDisconnect(const Args: String): Integer;
var
  Runtime: String;
begin
  Runtime := ExpandConstant('{app}\runtime');
  if not Exec(Runtime + '\node\node.exe', '"' + Runtime + '\disconnect.js" ' + Args, Runtime, SW_HIDE, ewWaitUntilTerminated, Result) then Result := 0;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Count: Integer;
begin
  if CurUninstallStep <> usUninstall then Exit;
  Count := RunDisconnect('--count') - 10;
  if (Count > 0) and (Count < 100) then
    if SuppressibleMsgBox(FmtMessage(CustomMessage('DisconnectAgents'), [IntToStr(Count)]), mbConfirmation, MB_YESNO, IDYES) = IDYES then
      if RunDisconnect('') <> 0 then SuppressibleMsgBox(CustomMessage('DisconnectFailed'), mbError, MB_OK, IDOK);
end;
