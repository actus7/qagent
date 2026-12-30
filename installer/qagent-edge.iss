; QAgent installer for Microsoft Edge (Windows). Build: ISCC.exe installer\qagent-edge.iss -> dist-installer\
; It carries no extension files: Edge refuses a local .crx on unmanaged PCs, so the setup registers the Chrome Web
; Store ID in the registry and Edge downloads and updates the extension itself.
; https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/alternate-distribution-options

#define StoreId "lndomclieopafhhhpjbpcbghjhcjmbka"

[Setup]
AppId=QAgentEdgeExtension
AppName=QAgent para Microsoft Edge
; Version of this installer, not of the extension (Edge always gets the current store version).
AppVersion=1.0
AppPublisher=Alex Schmitt
AppPublisherURL=https://github.com/actus7/qagent
DefaultDirName={localappdata}\Programs\QAgent Edge
DisableDirPage=yes
DisableProgramGroupPage=yes
; Per-user (HKCU): no administrator password.
PrivilegesRequired=lowest
WizardStyle=modern
WizardSmallImageFile=..\chrome-extension\public\icon-128.png
OutputDir=..\dist-installer
OutputBaseFilename=QAgent-Setup-Edge

[Languages]
Name: "ptbr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[Messages]
; Edge installs external extensions switched off; only the user can turn them on. It also ignores edge:// URLs passed
; on the command line, so the address has to be typed.
ptbr.FinishedLabelNoIcons=Falta só ligar o QAgent. O Edge exige que você mesmo faça isso:%n%n1. No Edge, digite edge://extensions na barra de endereço e tecle Enter.%n2. Ligue a chave ao lado de "QAgent".%n3. No aviso do Edge, clique em "Habilitar extensão".%n%nSe o QAgent não estiver na lista, feche todas as janelas do Edge e abra de novo.
ptbr.FinishedHeadingLabel=QAgent instalado no Microsoft Edge

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Edge\Extensions\{#StoreId}"; ValueType: string; ValueName: "update_url"; ValueData: "https://clients2.google.com/service/update2/crx"; Flags: uninsdeletekey

[Run]
Filename: "{code:EdgePath}"; Description: "Abrir o Microsoft Edge"; Flags: postinstall nowait skipifsilent

[Code]
const
  AppPath = 'Software\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe';

function EdgePath(Param: String): String;
begin
  if not RegQueryStringValue(HKLM, AppPath, '', Result) then
    if not RegQueryStringValue(HKCU, AppPath, '', Result) then
      Result := '';
end;

function InitializeSetup(): Boolean;
begin
  Result := EdgePath('') <> '';
  if not Result then
    SuppressibleMsgBox('O Microsoft Edge não foi encontrado neste computador. Instale o Edge e execute este instalador de novo.', mbCriticalError, MB_OK, IDOK);
end;
