# Runs the scraper and appends its output to logs/scrape.log.
# Used by the JerbMatcherScraper scheduled task; can also be run by hand.
$ErrorActionPreference = 'Continue'

$ScraperDir = Split-Path -Parent $PSScriptRoot
$LogDir = Join-Path $ScraperDir 'logs'
$Log = Join-Path $LogDir 'scrape.log'

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Location -LiteralPath $ScraperDir

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
Add-Content -LiteralPath $Log -Value "===== $stamp ====="
& node --env-file-if-exists=.env src/index.js *>> $Log
exit $LASTEXITCODE
