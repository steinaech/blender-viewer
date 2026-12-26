!define BV_CONTEXT_KEY_DIR "Software\Classes\Directory\shell\BlenderViewer"
!define BV_CONTEXT_KEY_BG  "Software\Classes\Directory\Background\shell\BlenderViewer"
!define BV_CONTEXT_LABEL   "Open in Blender Viewer"

!macro customInstall
  # Use trailing "\." so drive roots like "E:\" never end with a backslash before the closing quote.
  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_DIR}" "" "${BV_CONTEXT_LABEL}"
  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_DIR}" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_DIR}\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--open-folder=%1\."'

  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_BG}" "" "${BV_CONTEXT_LABEL}"
  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_BG}" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "${BV_CONTEXT_KEY_BG}\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--open-folder=%V\."'

  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  DeleteRegKey SHELL_CONTEXT "${BV_CONTEXT_KEY_DIR}"
  DeleteRegKey SHELL_CONTEXT "${BV_CONTEXT_KEY_BG}"
!macroend
