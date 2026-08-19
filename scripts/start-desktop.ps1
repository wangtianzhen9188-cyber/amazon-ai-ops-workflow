param(
  [switch]$NoOpen
)

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$LogFile = Join-Path $ProjectRoot "amazon-workflow-desktop.log"
Set-Location $ProjectRoot

function Write-AmazonWorkflowLog {
  param([string]$Message)
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

Write-AmazonWorkflowLog "Desktop launcher started."

function Test-AmazonWorkflowServer {
  param([int]$Port)
  try {
    Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/status" -TimeoutSec 1 | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Test-PortListening {
  param([int]$Port)
  try {
    $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    return [bool]$connection
  } catch {
    return $false
  }
}

function Get-AmazonWorkflowPort {
  $ports = 8787..8797

  foreach ($candidate in $ports) {
    if (Test-AmazonWorkflowServer -Port $candidate) {
      Write-AmazonWorkflowLog "Found running Amazon workflow server on port $candidate."
      return $candidate
    }
  }

  foreach ($candidate in $ports) {
    if (!(Test-PortListening -Port $candidate)) {
      Write-AmazonWorkflowLog "Selected free port $candidate."
      return $candidate
    }
    Write-AmazonWorkflowLog "Port $candidate is occupied by another service."
  }

  throw "No free port found in range 8787-8797."
}

if (!(Test-Path (Join-Path $ProjectRoot "node_modules"))) {
  Write-AmazonWorkflowLog "node_modules missing, running npm install."
  npm install
}

if (!(Test-Path (Join-Path $ProjectRoot "dist/index.html"))) {
  Write-AmazonWorkflowLog "dist missing, running npm run build."
  npm run build
}

$Port = Get-AmazonWorkflowPort
$AppUrl = "http://127.0.0.1:$Port/"

if (!(Test-AmazonWorkflowServer -Port $Port)) {
  Write-AmazonWorkflowLog "Server is not running, starting hidden server process on port $Port."
  $serverScript = Join-Path $ProjectRoot "scripts/start-server.ps1"
  Start-Process powershell.exe -WindowStyle Hidden -WorkingDirectory $ProjectRoot -ArgumentList @(
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    "`"$serverScript`"",
    "-Port",
    "$Port"
  )

  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-AmazonWorkflowServer -Port $Port) {
      $ready = $true
      break
    }
  }

  if (!$ready) {
    Write-AmazonWorkflowLog "Server startup timed out."
    throw "Amazon workflow server startup timed out. Run npm start in the project folder to see details."
  }
}

if ($NoOpen) {
  Write-AmazonWorkflowLog "NoOpen specified; server ready at $AppUrl"
  Write-Output $AppUrl
  return
}

function Get-AppBrowser {
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
  )

  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) {
      return $candidate
    }
  }

  return $null
}

$browser = Get-AppBrowser
if ($browser) {
  Write-AmazonWorkflowLog "Opening app window with $browser"
  Start-Process $browser -ArgumentList @(
    "--app=$AppUrl",
    "--new-window",
    "--class=AmazonOpsWorkflow",
    "--user-data-dir=$ProjectRoot\.amazon-workflow-profile"
  )
} else {
  Write-AmazonWorkflowLog "Chrome/Edge not found, opening default browser."
  Start-Process $AppUrl
}
