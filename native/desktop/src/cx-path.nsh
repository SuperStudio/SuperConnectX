; 使用程序自己的 Unicode 注册表接口，避免 NSIS 的字符串长度限制截断用户的 PATH。
!include "LogicLib.nsh"
!include "WinMessages.nsh"

!macro SCX_CLI_PATH Action
  Push $0
  ClearErrors
  ExecWait '"$INSTDIR\superconnectx.exe" --scx-${Action}-cx-path' $0
  ${If} ${Errors}
    DetailPrint "cx PATH helper could not start."
  ${ElseIf} $0 == 0
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=2000
  ${Else}
    DetailPrint "cx PATH unchanged."
  ${EndIf}
  ClearErrors
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro SCX_CLI_PATH install
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro SCX_CLI_PATH uninstall
!macroend
