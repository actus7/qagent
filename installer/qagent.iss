; QAgent installer for Chrome and Edge (Windows). Build: ISCC.exe installer\qagent.iss -> dist-installer\
; It carries no extension files: both browsers refuse a local .crx on unmanaged PCs, so the setup registers the Chrome
; Web Store ID in the registry and each browser downloads and updates the extension itself.
; https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions
; https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/alternate-distribution-options

#define StoreId "lndomclieopafhhhpjbpcbghjhcjmbka"
#define UpdateUrl "https://clients2.google.com/service/update2/crx"
; A test build passes /DRegBase=Software\QAgentTest, so it does not touch the real browsers.
#ifndef RegBase
  #define RegBase "Software"
#endif

[Setup]
; The ID of the first, Edge-only installer: running this one replaces it.
AppId=QAgentEdgeExtension
AppName=QAgent
; Version of this installer, not of the extension (the browser always gets the current store version).
AppVersion=2.0
AppPublisher=Alex Schmitt
AppPublisherURL=https://github.com/actus7/qagent
DefaultDirName={localappdata}\Programs\QAgent Edge
DisableDirPage=yes
DisableProgramGroupPage=yes
; What is installed now decides what is ticked, not an earlier run.
UsePreviousTasks=no
; Per-user (HKCU): no administrator password.
PrivilegesRequired=lowest
WizardStyle=modern
WizardSmallImageFile=..\chrome-extension\public\icon-128.png
OutputDir=..\dist-installer
OutputBaseFilename=QAgent-Setup

[Languages]
Name: "ptbr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Messages]
ptbr.WizardSelectTasks=Escolha os navegadores
ptbr.SelectTasksDesc=Em quais navegadores você quer instalar ou atualizar o QAgent?
ptbr.SelectTasksLabel2=Marque os navegadores e clique em Avançar. Só aparecem os que estão instalados neste computador.
; Browsers install external extensions switched off; only the user can turn them on. They also ignore internal
; addresses passed on the command line, so the address has to be typed.
ptbr.FinishedLabelNoIcons=Falta só ligar o QAgent. O navegador exige que você mesmo faça isso:%n%n1. Digite chrome://extensions (no Edge, edge://extensions) na barra de endereço e tecle Enter.%n2. Ligue a chave ao lado de "QAgent" e confirme o aviso.%n%nJá tinha o QAgent? O navegador o atualiza sozinho em algumas horas. Para atualizar agora, ligue o "Modo do desenvolvedor" nessa página e clique em "Atualizar".%n%nSe o QAgent não estiver na lista, feche todas as janelas do navegador e abra de novo.
ptbr.FinishedHeadingLabel=QAgent registrado nos navegadores

[Tasks]
Name: "chrome"; Description: "Google Chrome"; Check: HasBrowser('chrome.exe')
Name: "edge"; Description: "Microsoft Edge"; Check: HasBrowser('msedge.exe')

[Registry]
Root: HKCU; Subkey: "{#RegBase}\Google\Chrome\Extensions\{#StoreId}"; ValueType: string; ValueName: "update_url"; ValueData: "{#UpdateUrl}"; Tasks: chrome; Flags: uninsdeletekey
Root: HKCU; Subkey: "{#RegBase}\Microsoft\Edge\Extensions\{#StoreId}"; ValueType: string; ValueName: "update_url"; ValueData: "{#UpdateUrl}"; Tasks: edge; Flags: uninsdeletekey

[Run]
Filename: "{code:BrowserPath|chrome.exe}"; Description: "Abrir o Google Chrome"; Tasks: chrome; Flags: postinstall nowait skipifsilent
Filename: "{code:BrowserPath|msedge.exe}"; Description: "Abrir o Microsoft Edge"; Tasks: edge; Flags: postinstall nowait skipifsilent

[Code]
const
  AppPaths = 'Software\Microsoft\Windows\CurrentVersion\App Paths\';

function BrowserPath(Exe: String): String;
begin
  if not RegQueryStringValue(HKLM, AppPaths + Exe, '', Result) then
    if not RegQueryStringValue(HKCU, AppPaths + Exe, '', Result) then
      Result := '';
end;

function HasBrowser(Exe: String): Boolean;
begin
  Result := BrowserPath(Exe) <> '';
end;

function InitializeSetup(): Boolean;
begin
  Result := HasBrowser('chrome.exe') or HasBrowser('msedge.exe');
  if not Result then
    SuppressibleMsgBox('Nenhum navegador compatível foi encontrado. Instale o Google Chrome ou o Microsoft Edge e execute este instalador de novo.', mbCriticalError, MB_OK, IDOK);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := (CurPageID <> wpSelectTasks) or (WizardSelectedTasks(False) <> '');
  if not Result then
    SuppressibleMsgBox('Marque pelo menos um navegador.', mbError, MB_OK, IDOK);
end;
