param(
  [string]$ClientPath = "",
  [string]$Company = "",
  [string]$Username = "",
  [string]$Password = "",
  [string]$ListenHost = "127.0.0.1",
  [int]$SocketPort = 1888,
  [int]$RequestTimeoutMs = 120000,
  [int]$Port = 8787,
  [switch]$SkipTest
)

$ErrorActionPreference = "Stop"

function Read-SecretText {
  param([string]$Prompt)
  $secure = Read-Host $Prompt -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  }
}

if ([string]::IsNullOrWhiteSpace($ClientPath)) {
  $ClientPath = Read-Host "Ziniao client path, for example C:\Program Files\Ziniao\Ziniao.exe"
}

if ([string]::IsNullOrWhiteSpace($Company)) {
  $Company = Read-Host "Ziniao company"
}

if ([string]::IsNullOrWhiteSpace($Username)) {
  $Username = Read-Host "Ziniao automation username"
}

if ([string]::IsNullOrWhiteSpace($Password)) {
  $Password = Read-SecretText "Ziniao automation password"
}

if ([string]::IsNullOrWhiteSpace($ClientPath)) { throw "Client path is required." }
if ([string]::IsNullOrWhiteSpace($Company)) { throw "Company is required." }
if ([string]::IsNullOrWhiteSpace($Username)) { throw "Username is required." }
if ([string]::IsNullOrWhiteSpace($Password)) { throw "Password is required." }

$body = @{
  clientPath = $ClientPath.Trim()
  listenHost = $ListenHost.Trim()
  socketPort = $SocketPort
  company = $Company.Trim()
  username = $Username.Trim()
  password = $Password.Trim()
  requestTimeoutMs = $RequestTimeoutMs
} | ConvertTo-Json -Compress

$base = "http://127.0.0.1:$Port"

try {
  $saved = Invoke-RestMethod -Uri "$base/api/ziniao/config" -Method Put -ContentType "application/json" -Body $body -TimeoutSec 20
} catch {
  throw "Cannot reach local workflow service at $base. Open the desktop app first, then run this script again. $($_.Exception.Message)"
}

Write-Host "Saved Ziniao WebDriver config:"
Write-Host "  Client Path: $($saved.clientPath)"
Write-Host "  Local URL: http://$($saved.listenHost):$($saved.socketPort)"
Write-Host "  Company: $($saved.company)"
Write-Host "  Username: $($saved.username)"
Write-Host "  Password: $($saved.passwordMasked)"

if (-not $SkipTest) {
  $test = Invoke-RestMethod -Uri "$base/api/ziniao/test" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 20
  if ($test.ok) {
    Write-Host "Ziniao local service reachable: $($test.msg)"
  } else {
    Write-Host "Ziniao test failed: $($test.msg)"
    Write-Host "If the config is correct, start the client with scripts/start-desktop.cmd or click Start Client in the app."
    exit 2
  }
}
