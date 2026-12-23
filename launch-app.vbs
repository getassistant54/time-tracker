Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = scriptDir

' If the tracker window is already open, just focus/restore it instead of opening a second window
If WshShell.AppActivate("TimeTracker") Then
  WshShell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command ""Add-Type 'using System;using System.Runtime.InteropServices;public class W{[DllImport(\""user32.dll\"")]public static extern bool IsIconic(IntPtr h);[DllImport(\""user32.dll\"")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport(\""user32.dll\"")]public static extern bool SetForegroundWindow(IntPtr h);}'; Get-Process chrome,msedge -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle -like '*TimeTracker*'} | Select-Object -First 1 | ForEach-Object { if([W]::IsIconic($_.MainWindowHandle)){[W]::ShowWindow($_.MainWindowHandle,9)}; [W]::SetForegroundWindow($_.MainWindowHandle) }""", 0, False
  WScript.Quit 0
End If

Function IsServerReady()
  IsServerReady = False
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 400, 400, 400, 400
  http.Open "GET", "http://127.0.0.1:47321/api/status", False
  http.Send
  If Err.Number = 0 Then
    Dim st
    st = http.Status
    If Err.Number = 0 Then
      If st = 200 Then IsServerReady = True
    End If
  End If
  On Error GoTo 0
End Function

Dim nodeExe, serverJs
nodeExe = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"
serverJs = scriptDir & "\src\server.js"

If Not IsServerReady() Then
  WshShell.Run """" & nodeExe & """ """ & serverJs & """", 0, False
  Dim attempt
  For attempt = 1 To 25
    WScript.Sleep 300
    If IsServerReady() Then Exit For
  Next
End If

Dim url, chromePaths(2), i, launched
url = "http://127.0.0.1:47321"
chromePaths(0) = WshShell.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe")
chromePaths(1) = WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe")
chromePaths(2) = WshShell.ExpandEnvironmentStrings("%LocalAppData%\Google\Chrome\Application\chrome.exe")

launched = False
For i = 0 To 2
  If fso.FileExists(chromePaths(i)) Then
    WshShell.Run """" & chromePaths(i) & """ --app=" & url, 1, False
    launched = True
    Exit For
  End If
Next

If Not launched Then
  Dim edgePath
  edgePath = WshShell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe")
  If fso.FileExists(edgePath) Then
    WshShell.Run """" & edgePath & """ --app=" & url, 1, False
  Else
    WshShell.Run url, 1, False
  End If
End If
