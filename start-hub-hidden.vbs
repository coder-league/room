Set s = CreateObject("WScript.Shell")
s.Run """" & CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\start-hub.cmd""", 0, False
