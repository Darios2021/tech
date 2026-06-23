# Registers the tech_bot web control panel as a Windows Scheduled Task (AT LOGON).
#
# The panel is a long-lived HTTP daemon on 127.0.0.1:3456. It is the local face of
# the control core (pause/resume scheduler, run a topic, scan pending, edit settings)
# and the target the Telegram bot POSTs to. It must be alive whenever you want to
# control the scheduler from the browser or the phone.
#
# Daemon, not a cron: one AtLogon trigger, no execution time limit, auto-restart on
# failure. Single instance only (two servers collide on port 3456 with EADDRINUSE).
#
# Idempotent: re-run to update.  powershell -ExecutionPolicy Bypass -File scripts\register-panel-task.ps1
$ErrorActionPreference = 'Stop'

$TaskName = 'TechBotControlPanel'
$RepoRoot = 'C:\Proyectos\tech_bot'
$Launcher = Join-Path $RepoRoot 'scripts\panel-launcher.vbs'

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

# Start when the user logs on (the panel needs the user session for node).
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

# Daemon settings: single instance (avoid EADDRINUSE on 3456), no time limit,
# restart up to 3x if it dies.
$settings = New-ScheduledTaskSettingsSet `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

# Interactive logon, limited run level -- no admin rights needed.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Principal $principal `
  -Description 'tech_bot: local web control panel on 127.0.0.1:3456. Starts at logon, single instance, auto-restart.' | Out-Null

Write-Host "Registered '$TaskName' -- starts at logon, single instance, auto-restart."
