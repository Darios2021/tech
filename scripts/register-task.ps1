# Registers the tech_bot unattended study scheduler as a Windows Scheduled Task.
#
# Fires every 30 min between 15:00 and 23:00 in the logged-on user's interactive
# session (the headed exam browser needs a desktop), running scripts/tick.js
# through the hidden VBS launcher so the cheap ticks never flash a console.
#
# Idempotent: re-run to update -- it removes any previous registration first.
# Run from an elevated-or-normal PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1
$ErrorActionPreference = 'Stop'

$TaskName = 'TechBotStudyScheduler'
$RepoRoot = 'C:\Proyectos\tech_bot'
$Launcher = Join-Path $RepoRoot 'scripts\tick-launcher.vbs'

if (-not (Test-Path $Launcher)) {
  throw "Launcher not found: $Launcher"
}

# Idempotent: drop any previous registration before re-creating.
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed existing task '$TaskName'."
}

$action = New-ScheduledTaskAction -Execute 'wscript.exe' `
  -Argument "`"$Launcher`"" `
  -WorkingDirectory $RepoRoot

# Daily window 15:00 -> 23:00, repeating every 30 min. A -Daily trigger has no
# native repetition, so we graft the repetition block from a -Once trigger.
$trigger = New-ScheduledTaskTrigger -Daily -At '15:00'
$trigger.Repetition = (New-ScheduledTaskTrigger -Once -At '15:00' `
  -RepetitionInterval (New-TimeSpan -Minutes 30) `
  -RepetitionDuration (New-TimeSpan -Hours 8)).Repetition

# IgnoreNew: never start a second tick while one is mid-exam (~50 min runs).
$settings = New-ScheduledTaskSettingsSet `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 1)

# Interactive logon: runs in the user's desktop session so the headed browser
# can render. Limited run level -- no admin rights needed.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description 'tech_bot: unattended study/exam scheduler. Runs tick.js every 30 min between 15:00 and 23:00.' | Out-Null

Write-Host "Registered '$TaskName' -- every 30 min, 15:00-23:00, hidden wrapper."
