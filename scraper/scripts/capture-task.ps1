# Registers or removes a logon entry that keeps the capture server running in
# the background.
#
#   npm run capture:install:win
#   npm run capture:remove:win
#
# It first tries a Windows Scheduled Task (needs an elevated shell). When that
# is denied, it falls back to a Startup-folder entry, which starts the same
# hidden server at logon without needing admin.

param(
  [Parameter(Position = 0)]
  [ValidateSet('install', 'remove')]
  [string]$Action = 'install'
)

$ErrorActionPreference = 'Stop'

$TaskName = 'JerbCaptureServer'
$ScraperDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$Runner = Join-Path $PSScriptRoot 'run-capture.ps1'
$Log = Join-Path $ScraperDir 'logs\capture-server.log'
$PowerShell = (Get-Command powershell.exe).Source
$StartupDir = [Environment]::GetFolderPath('Startup')
$StartupFile = Join-Path $StartupDir 'JerbCaptureServer.vbs'

function Install-StartupEntry {
  $run = 'sh.Run "' + $PowerShell + ' -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""' + $Runner + '""", 0, False'
  $vbs = 'Set sh = CreateObject("WScript.Shell")' + "`r`n" + $run + "`r`n"
  Set-Content -LiteralPath $StartupFile -Value $vbs -Encoding ASCII
  Write-Output "Added logon entry: $StartupFile"
}

switch ($Action) {
  'install' {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      throw 'node was not found on PATH.'
    }

    $registered = $false
    try {
      $taskAction = New-ScheduledTaskAction `
        -Execute $PowerShell `
        -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $Runner + '"') `
        -WorkingDirectory $ScraperDir
      $trigger = New-ScheduledTaskTrigger -AtLogOn
      $settings = New-ScheduledTaskSettingsSet `
        -StartWhenAvailable `
        -DontStopOnIdleEnd `
        -AllowStartIfOnBatteries `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -ExecutionTimeLimit (New-TimeSpan -Seconds 0)
      Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $taskAction `
        -Trigger $trigger `
        -Settings $settings `
        -Description 'Runs the Jerb Matcher capture server at logon so the browser extension can save jobs.' `
        -Force | Out-Null
      $registered = $true
      Write-Output "Scheduled task '$TaskName' installed (starts at logon)."
    } catch {
      Write-Output 'Scheduled task needs an elevated shell; using the Startup folder instead.'
      Install-StartupEntry
    }

    if ($registered -and (Test-Path -LiteralPath $StartupFile)) {
      Remove-Item -LiteralPath $StartupFile -Force
    }
    Write-Output "Log: $Log"
  }
  'remove' {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $StartupFile) { Remove-Item -LiteralPath $StartupFile -Force }
    Write-Output "Removed '$TaskName' (task and Startup entry)."
  }
}
