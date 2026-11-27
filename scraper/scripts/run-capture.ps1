# Starts the capture server and appends its output to logs/capture-server.log.
# Used by the JerbCaptureServer scheduled task; can also be run by hand.
$ErrorActionPreference = 'Continue'

$ScraperDir = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $ScraperDir 'logs'
$Log = Join-Path $LogDir 'capture-server.log'

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Location -LiteralPath $ScraperDir

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -LiteralPath $Log -Value "===== $stamp ====="
& node --env-file-if-exists=.env scripts/capture-server.js 2>&1 | Out-File -LiteralPath $Log -Append -Encoding utf8
exit $LASTEXITCODE
