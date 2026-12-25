; Mise à jour sous Windows : attendre que plus rien n'utilise le programme avant de le remplacer.
;
; Pourquoi : juste avant de copier les fichiers, l'installateur de Tauri (CheckIfAppIsRunning) demande une seule
; fois à Windows qui utilise gestimarket.exe, et abandonne tout de suite si ce programme ne peut pas être
; fermé (« Autorisations insuffisantes pour fermer… »). Or un antivirus lit ce fichier pendant quelques secondes
; à une minute pour l'analyser : GestiMarket est alors fermé, l'installation abandonnée et rien n'est installé
; (constaté avec Avast en décembre 2026 ; tickets tauri-apps/tauri 16277 et 16809, ouverts).
;
; Ce crochet passe juste avant cette vérification. Il attend :
;   - 2 minutes au plus si le fichier est tenu par un programme que l'installateur ne peut pas fermer
;     (antivirus, service Windows, GestiMarket ouvert en administrateur) ;
;   - 10 secondes au plus, pendant une mise à jour, si c'est un programme ordinaire (GestiMarket qui se ferme) ;
;   - pas du tout si le fichier est libre.
; Ensuite, la vérification de Tauri se fait normalement. Essai automatique : scripts/essai-maj-windows.ps1.
; Même fichier, à ces mots près, que celui de la Console Eden Dev (console/src-tauri/nsis/attente.nsh).

!include LogicLib.nsh
!include "Win\RestartManager.nsh"

!define /ifndef ATTENTE_BLOQUE_MS 120000
!define /ifndef ATTENTE_FERMETURE_MS 10000
!define /ifndef ATTENTE_PAS_MS 250

!macro NSIS_HOOK_PREINSTALL
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6

  StrCpy $5 0 ; 1 : message d'attente déjà affiché
  System::Call 'kernel32::GetTickCount() i .r4'
  ${Do}
    ; $2 : nombre de programmes qui utilisent le fichier ; $3 : raisons empêchant de les fermer (0 : aucune)
    StrCpy $2 0
    StrCpy $3 0
    !insertmacro RestartManager_StartSession $6
    ${If} $6 != ""
      !insertmacro RestartManager_RegisterFile $6 "$INSTDIR\${MAINBINARYNAME}.exe"
      ${If} $0 = 0
        System::Call 'RSTRTMGR::RmGetList(i r6, *i 0 r2, *i 0, p 0, *i 0 r3) i .r0'
        ; 234 (ERROR_MORE_DATA) : au moins un programme utilise le fichier
        ${If} $0 <> 234
          StrCpy $2 0
          StrCpy $3 0
        ${EndIf}
      ${EndIf}
      !insertmacro RestartManager_EndSession $6
    ${EndIf}

    ; $1 : attente la plus longue dans ce cas
    ${If} $2 = 0
      ${ExitDo}
    ${ElseIf} $3 <> 0
      StrCpy $1 ${ATTENTE_BLOQUE_MS}
    ${ElseIf} $UpdateMode = 1
      StrCpy $1 ${ATTENTE_FERMETURE_MS}
    ${Else}
      ; Installation à la main, GestiMarket ouvert : Tauri propose lui-même de la fermer.
      ${ExitDo}
    ${EndIf}

    System::Call 'kernel32::GetTickCount() i .r0'
    IntOp $0 $0 - $4
    ${If} $0 >= $1
      ${ExitDo}
    ${EndIf}
    ${If} $3 <> 0
    ${AndIf} $5 = 0
      StrCpy $5 1
      DetailPrint "${PRODUCTNAME} est encore utilisé par un autre programme, souvent l'antivirus qui le vérifie. L'installation continue toute seule (2 minutes au plus)…"
    ${EndIf}
    Sleep ${ATTENTE_PAS_MS}
  ${Loop}

  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
