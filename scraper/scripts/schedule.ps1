# Registers or removes a Windows Scheduled Task for the scraper.
#
#   npm run schedule:install:win
#   npm run schedule:remove:win
#
# The task runs at 08:00, 12:00, 16:00 and 20:00 as the current user and
# appends output to scraper/logs/scrape.log.

param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'remove')]
  [string]$Action = 'install'
)

$ErrorActionPreference = 'Stop'

$TaskName = 'JerbMatcherScraper'
$ScraperDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Runner = Join-Path $PSScriptRoot 'run-scrape.ps1'
$Log = Join-Path $ScraperDir 'logs\scrape.log'
$PowerShell = (Get-Command powershell.exe).Source

switch ($Action) {
  'install' {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      throw 'node was not found on PATH.'
    }

    $taskAction = New-ScheduledTaskAction `
      -Execute $PowerShell `
      -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + $Runner + '"') `
      -WorkingDirectory $ScraperDir

    $triggers = @(
      New-ScheduledTaskTrigger -Daily -At '08:00'
      New-ScheduledTaskTrigger -Daily -At '12:00'
      New-ScheduledTaskTrigger -Daily -At '16:00'
      New-ScheduledTaskTrigger -Daily -At '20:00'
    )

    $settings = New-ScheduledTaskSettingsSet `
      -StartWhenAvailable `
      -DontStopOnIdleEnd `
      -AllowStartIfOnBatteries `
      -ExecutionTimeLimit (New-TimeSpan -Hours 2)

    Register-ScheduledTask `
      -TaskName $TaskName `
      -Action $taskAction `
      -Trigger $triggers `
      -Settings $settings `
      -Description 'Runs the Jerb Matcher scraper at 08:00, 12:00, 16:00 and 20:00.' `
      -Force | Out-Null

    Write-Output "Scheduled task '$TaskName' installed."
    Write-Output "Runs at 08:00, 12:00, 16:00 and 20:00. Log: $Log"
  }
  'remove' {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Output "Scheduled task '$TaskName' removed."
  }
}
