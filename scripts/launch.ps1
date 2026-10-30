param([switch]$Background)

$root = Split-Path -Parent $PSScriptRoot
$url = 'http://localhost:5173'

function Test-Up($address) {
  try { return (Invoke-WebRequest $address -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { return $false }
}

function Test-Aarvis {
  $tokenFile = Join-Path $root '.aarvis\session-token'
  if (-not (Test-Path $tokenFile)) { return $false }
  try {
    $token = (Get-Content $tokenFile -Raw).Trim()
    $health = Invoke-RestMethod "$url/api/health" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 12
    return $health.ok -eq $true
  } catch { return $false }
}

# Local AI: start Ollama if it is not already answering.
if (-not (Test-Up 'http://127.0.0.1:11434/api/tags')) {
  $ollama = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama app.exe'
  if (Test-Path $ollama) { Start-Process $ollama -WindowStyle Hidden }
}

# Aarvis server and dashboard: start hidden if they are not already running.
if (-not (Test-Aarvis)) {
  $logs = Join-Path $root '.aarvis'
  New-Item -ItemType Directory -Force $logs | Out-Null
  $env:AARVIS_NO_OPEN = '1'
  Start-Process node -ArgumentList 'scripts\start.mjs' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs 'server.log') -RedirectStandardError (Join-Path $logs 'server.err.log')
  for ($i = 0; $i -lt 90 -and -not (Test-Aarvis); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Aarvis)) {
    if (-not $Background) {
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.MessageBox]::Show("Aarvis could not start. Check .aarvis\server.err.log in $root. No alternate port was opened.", 'Aarvis startup') | Out-Null
    }
    return
  }
}

# Background mode (used at login) starts the services without opening a window.
if ($Background) { return }

# Open Aarvis in its own Chrome app window (same profile, so the microphone permission is remembered).
$chrome = (Get-Command chrome -ErrorAction SilentlyContinue).Source
if (-not $chrome) {
  $chrome = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if ($chrome) { Start-Process $chrome "--app=$url" } else { Start-Process $url }
