param(
  [int]$Port = 0
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LogFile = Join-Path $ProjectRoot "amazon-workflow-server.log"
Set-Location $ProjectRoot

if ($Port -le 0) {
  $parsedPort = 0
  if ($env:PORT -and [int]::TryParse($env:PORT, [ref]$parsedPort)) {
    $Port = $parsedPort
  } else {
    $Port = 8787
  }
}

$env:PORT = "$Port"
"[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Starting Amazon workflow server on port $Port" | Set-Content -LiteralPath $LogFile -Encoding UTF8
& npm start 2>&1 | ForEach-Object {
  Add-Content -LiteralPath $LogFile -Value $_.ToString() -Encoding UTF8
}
exit $LASTEXITCODE
