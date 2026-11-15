' Together-Watch (lianji) launcher - starts hidden, no console window.
' Keep this file ASCII-only: .vbs is parsed as ANSI by default.

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

here = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = here

cmd = "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & here & "\tools\launch.ps1"""
sh.Run cmd, 0, False
