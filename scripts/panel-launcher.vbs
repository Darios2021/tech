' Hidden launcher for the tech_bot web control panel.
'
' Started at logon by the TechBotControlPanel scheduled task. Runs the panel
' HTTP server (src/panel.js) on 127.0.0.1:3456 through wscript with window style 0
' so no console flashes. The panel is a long-lived daemon: open http://localhost:3456
' in a browser to control the scheduler (pause/resume, run topic, scan pending, settings).
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "C:\Proyectos\tech_bot"
sh.Run "node src/panel.js", 0, False
