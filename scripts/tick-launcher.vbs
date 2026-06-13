' Hidden launcher for the tech_bot scheduler tick.
'
' Windows Task Scheduler fires this every 30 min during the study window. Running
' node through wscript with window style 0 keeps the cheap ticks from flashing a
' console (the "console that opened by itself" symptom). When an exam actually
' runs, the headed Playwright browser still shows on the desktop -- only this
' wrapper is hidden.
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "C:\Proyectos\tech_bot"
sh.Run "node scripts/tick.js", 0, False
