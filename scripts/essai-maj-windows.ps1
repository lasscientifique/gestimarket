# Essai (intégration continue seulement) de la mise à jour sous Windows quand un autre programme utilise encore
# GestiMarket : antivirus qui lit gestimarket.exe, ou ancienne version encore ouverte.
# Voir src-tauri/nsis/attente.nsh. À lancer après « tauri build --debug --bundles nsis ».
#
# L'antivirus est joué par une tâche SYSTEM qui garde le fichier ouvert. L'installateur tourne sans les droits
# d'administrateur, comme chez la personne : Windows répond alors « permission refusée » pour ce programme.
# Trois installateurs sont comparés : celui de GestiMarket, le même SANS l'attente (témoin : il doit échouer, sinon
# l'essai ne prouve rien) et le même avec une attente de 4 secondes (il doit abandonner proprement).
#
# -Sonde <fichier> -Vers <texte> : écrit ce que Windows répond pour ce fichier (lecture seule).
param([string]$Sonde, [string]$Vers)
$ErrorActionPreference = "Stop"

Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

/// Qui utilise ce fichier ? (gestionnaire de redémarrage de Windows, sans jamais rien fermer)
public static class Occupation {
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] files, uint a, IntPtr apps, uint s, string[] services);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint n, IntPtr list, ref uint reasons);
  public static string Lire(string file) {
    uint h;
    int r = RmStartSession(out h, 0, new StringBuilder(64));
    if (r != 0) return "session impossible (" + r + ")";
    try {
      r = RmRegisterResources(h, 1, new[] { file }, 0, IntPtr.Zero, 0, null);
      if (r != 0) return "fichier refusé (" + r + ")";
      uint needed, n = 0, reasons = 0;
      r = RmGetList(h, out needed, ref n, IntPtr.Zero, ref reasons);
      return "code=" + r + " programmes=" + needed + " raisons=" + reasons;
    } finally { RmEndSession(h); }
  }
}

/// Lance un programme sans les droits d'administrateur (même compte, comme « runas /trustlevel »).
public static class SansDroits {
  [StructLayout(LayoutKind.Sequential)] struct Label { public IntPtr Sid; public uint Attributes; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup {
    public int cb; public string r1, desktop, title; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct Info { public IntPtr process, thread; public int pid, tid; }
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SaferCreateLevel(uint scope, uint level, uint open, out IntPtr h, IntPtr r);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SaferComputeTokenFromLevel(IntPtr level, IntPtr token, out IntPtr result, uint flags, IntPtr r);
  [DllImport("advapi32.dll")] static extern bool SaferCloseLevel(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool ConvertStringSidToSid(string s, out IntPtr sid);
  [DllImport("advapi32.dll")] static extern int GetLengthSid(IntPtr sid);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr token, int cls, ref Label info, int len);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref Startup si, out Info pi);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static void Ok(bool r, string what) { if (!r) throw new Win32Exception(Marshal.GetLastWin32Error(), what); }
  public static int Lancer(string cmd) {
    IntPtr level, token, sid;
    Ok(SaferCreateLevel(2, 0x20000, 1, out level, IntPtr.Zero), "SaferCreateLevel");
    try { Ok(SaferComputeTokenFromLevel(level, IntPtr.Zero, out token, 0, IntPtr.Zero), "SaferComputeTokenFromLevel"); } finally { SaferCloseLevel(level); }
    try {
      Ok(ConvertStringSidToSid("S-1-16-8192", out sid), "niveau moyen");
      var label = new Label { Sid = sid, Attributes = 0x20 };
      Ok(SetTokenInformation(token, 25, ref label, Marshal.SizeOf(typeof(Label)) + GetLengthSid(sid)), "SetTokenInformation");
      var si = new Startup(); si.cb = Marshal.SizeOf(typeof(Startup));
      Info pi;
      Ok(CreateProcessAsUser(token, null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref si, out pi), "CreateProcessAsUser");
      CloseHandle(pi.thread); dernier = pi.process;
      return pi.pid;
    } finally { CloseHandle(token); }
  }
  static IntPtr dernier;
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  /// Code de fin du dernier programme lancé, ou null s'il tourne encore après ce délai.
  public static int? Attendre(int ms) {
    if (WaitForSingleObject(dernier, (uint)ms) != 0) return null;
    int code; GetExitCodeProcess(dernier, out code); return code;
  }
}
'@

if ($Sonde) { [Occupation]::Lire($Sonde) | Set-Content -Path $Vers -Encoding utf8; exit 0 }
if ($env:GITHUB_ACTIONS -ne "true") { throw "Cet essai installe vraiment GestiMarket : il ne tourne que dans l'intégration continue." }

$nsi = Resolve-Path "src-tauri/target/debug/nsis/x64/installer.nsi"
# Pas d'empreinte : Tauri écrit « NSS » (type d'installateur) dans le programme emballé, puis remet l'original.
$version = (Get-Content "src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json).version
$taille = (Get-Item "src-tauri/target/debug/gestimarket.exe").Length
$setup = (Get-ChildItem "src-tauri/target/debug/bundle/nsis/*-setup.exe" | Select-Object -First 1).FullName
$makensis = "$env:LOCALAPPDATA\tauri\NSIS\makensis.exe"
$dossier = "$env:LOCALAPPDATA\GestiMarket"
$exe = "$dossier\gestimarket.exe"
$echecs = 0
$bilan = @()
$travail = New-Item -ItemType Directory -Force "$env:RUNNER_TEMP\essai-maj"

# « Ancienne version » : petite fenêtre, différente de GestiMarket compilé.
$ancienne = "$travail\ancienne.exe"
powershell.exe -NoProfile -Command "Add-Type -ReferencedAssemblies System.Windows.Forms -OutputType WindowsApplication -OutputAssembly '$ancienne' -TypeDefinition 'class P { [System.STAThread] static void Main() { System.Windows.Forms.Application.Run(new System.Windows.Forms.Form()); } }'"
if (-not (Test-Path $ancienne)) { throw "ancienne version d'essai non compilée" }

# Variantes de l'installateur, à partir du script produit par Tauri (sans compression : fabriquées plus vite).
function Compiler([string]$nom, [scriptblock]$changer) {
  $texte = Get-Content $nsi -Raw
  $change = (& $changer $texte) -replace '(?m)^(!define OUTFILE) .*$', "`$1 `"$nom.exe`"" `
    -replace '(?m)^(\s*)SetCompressor .*$', '$1SetCompress off'
  $script = Join-Path (Split-Path $nsi) "$nom.nsi"
  [IO.File]::WriteAllText($script, $change, [Text.UTF8Encoding]::new($true))
  & $makensis -INPUTCHARSET UTF8 -OUTPUTCHARSET UTF8 -V2 $script | Out-Host
  if ($LASTEXITCODE) { throw "makensis : variante « $nom »" }
  Join-Path (Split-Path $nsi) "$nom.exe"
}
$temoin = Compiler "temoin" { param($t)
  if ($t -notmatch '(?m)^!include ".*attente\.nsh"') { throw "l'installateur ne contient pas attente.nsh" }
  $t -replace '(?m)^!include ".*attente\.nsh".*$', '' }
$court = Compiler "court" { param($t) "!define ATTENTE_BLOQUE_MS 4000`r`n" + $t }

function Remettre {
  New-Item -ItemType Directory -Force $dossier | Out-Null
  # Le programme arrêté juste avant peut tenir le fichier encore un instant.
  for ($i = 0; ; $i++) { try { Copy-Item $ancienne $exe -Force; return } catch { if ($i -ge 20) { throw }; Start-Sleep -Milliseconds 500 } }
}
function Installee { $f = Get-Item $exe; $f.Length -eq $taille -and $f.VersionInfo.FileVersion -eq $version }

# Joue l'antivirus : une tâche SYSTEM lit le fichier pendant ce temps.
function Occuper([int]$secondes) {
  $tenu = "$travail\tenu.txt"
  Remove-Item $tenu -ErrorAction SilentlyContinue
  $code = "`$f = [IO.File]::Open('$exe', 'Open', 'Read', 'Read'); Set-Content '$tenu' ok; Start-Sleep $secondes; `$f.Dispose()"
  $action = New-ScheduledTaskAction -Execute powershell.exe -Argument "-NoProfile -EncodedCommand $([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code)))"
  Register-ScheduledTask -TaskName essai-antivirus -Action $action -User SYSTEM -RunLevel Highest -Force | Out-Null
  Start-ScheduledTask essai-antivirus
  for ($i = 0; $i -lt 150 -and -not (Test-Path $tenu); $i++) { Start-Sleep -Milliseconds 200 }
  if (-not (Test-Path $tenu)) { throw "la tâche qui joue l'antivirus n'a pas démarré" }
  $reponse = "$travail\sonde.txt"
  Remove-Item $reponse -ErrorAction SilentlyContinue
  [void][SansDroits]::Lancer("pwsh.exe -NoProfile -File `"$PSCommandPath`" -Sonde `"$exe`" -Vers `"$reponse`"")
  [void][SansDroits]::Attendre(30000)
  $script:bilan += "  pendant la lecture, Windows répond : $(Get-Content $reponse -ErrorAction SilentlyContinue)"
}
function Liberer { Stop-ScheduledTask essai-antivirus -ErrorAction SilentlyContinue; Unregister-ScheduledTask essai-antivirus -Confirm:$false -ErrorAction SilentlyContinue }

function Essai([string]$nom, [string]$installateur, [string]$options, [int]$delai, [scriptblock]$attendu) {
  $montre = [Diagnostics.Stopwatch]::StartNew()
  $id = [SansDroits]::Lancer("`"$installateur`" $options")
  $code = [SansDroits]::Attendre($delai * 1000)
  $s = [Math]::Round($montre.Elapsed.TotalSeconds, 1)
  if ($null -eq $code) { taskkill.exe /PID $id /T /F | Out-Null; Start-Sleep 1 }
  $installee = Installee
  $detail = "code $(if ($null -eq $code) { 'aucun (arrêté)' } else { $code }), $s s, nouvelle version $(if ($installee) { 'installée' } else { 'non installée' })"
  $bon = & $attendu $code $s $installee
  if (-not $bon) { $script:echecs++ }
  $script:bilan += "$(if ($bon) { 'OK' } else { 'ÉCHEC' }) $nom : $detail"
}

try {
  # /P /UPDATE : exactement ce que lance la mise à jour en un clic.
  Remettre
  Essai "fichier libre, installation directe" $setup "/P /UPDATE" 180 { param($code, $s, $ok) $code -eq 0 -and $ok }

  Remettre; Occuper 60
  Essai "témoin sans l'attente, antivirus : le défaut est reproduit" $temoin "/S /UPDATE" 40 { param($code, $s, $ok) $null -ne $code -and $code -ne 0 -and -not $ok }
  Liberer

  Remettre; Occuper 30
  Essai "antivirus pendant 30 s : l'installateur attend puis installe" $setup "/P /UPDATE" 120 { param($code, $s, $ok) $code -eq 0 -and $ok -and $s -ge 5 }
  Liberer

  Remettre; Occuper 60
  Essai "antivirus qui ne finit pas : abandon après l'attente (4 s ici)" $court "/S /UPDATE" 40 { param($code, $s, $ok) $null -ne $code -and $code -ne 0 -and -not $ok -and $s -ge 4 }
  Liberer

  Remettre
  $ouverte = [SansDroits]::Lancer("`"$exe`"")
  Start-Sleep 2
  Essai "ancienne version encore ouverte : fermée puis remplacée" $setup "/P /UPDATE" 120 { param($code, $s, $ok) $code -eq 0 -and $ok -and -not (Get-Process -Id $ouverte -ErrorAction SilentlyContinue) }
} finally { Liberer }

# Le détail va dans l'annotation : elle se lit sans compte GitHub, le journal non.
$bilan | Write-Host
Write-Host "::$(if ($echecs) { 'error' } else { 'notice' }) title=Mise à jour Windows ($(5 - $echecs) essais réussis sur 5)::$($bilan -join '%0A')"
if ($echecs) { exit 1 }
