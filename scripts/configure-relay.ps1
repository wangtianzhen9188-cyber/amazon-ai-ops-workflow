param(
  [string]$BaseURL = "",
  [string]$ApiKey = "",
  [string]$TextModel = "gpt-5.5",
  [string]$ImageModel = "gpt-image-2",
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

if ([string]::IsNullOrWhiteSpace($BaseURL)) {
  $BaseURL = Read-Host "Relay Base URL, for example https://your-relay.example.com/v1"
}

if ([string]::IsNullOrWhiteSpace($ApiKey)) {
  $ApiKey = Read-SecretText "Relay API Key"
}

if ([string]::IsNullOrWhiteSpace($BaseURL)) {
  throw "Base URL is required."
}

if ([string]::IsNullOrWhiteSpace($ApiKey)) {
  throw "API Key is required."
}

$BaseURL = $BaseURL.Trim().TrimEnd("/")
$body = @{
  providerType = "openai-compatible"
  baseURL = $BaseURL
  apiKey = $ApiKey.Trim()
  textModel = $TextModel.Trim()
  imageModel = $ImageModel.Trim()
} | ConvertTo-Json -Compress

$base = "http://127.0.0.1:$Port"

try {
  $saved = Invoke-RestMethod -Uri "$base/api/provider-config" -Method Put -ContentType "application/json" -Body $body -TimeoutSec 20
} catch {
  throw "Cannot reach local workflow service at $base. Open the desktop app first, then run this script again. $($_.Exception.Message)"
}

Write-Host "Saved relay provider:"
Write-Host "  Base URL: $($saved.baseURL)"
Write-Host "  Text Model: $($saved.textModel)"
Write-Host "  Image Model: $($saved.imageModel)"
Write-Host "  API Key: $($saved.apiKeyMasked)"

if (-not $SkipTest) {
  $test = Invoke-RestMethod -Uri "$base/api/provider-test" -Method Post -ContentType "application/json" -Body "{}" -TimeoutSec 60
  if ($test.ok) {
    Write-Host "Connection test passed: $($test.message)"
  } else {
    Write-Host "Connection test failed: $($test.message)"
    exit 2
  }
}
