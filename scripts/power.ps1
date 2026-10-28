param(
  [Parameter(Mandatory = $true)][ValidateSet('low', 'normal', 'restore', 'monitors-off', 'monitors-on', 'keep-awake')][string]$Action,
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$stateFile = Join-Path (Join-Path $Root '.aarvis') 'power-state.json'

function Invoke-PowerCfg([string[]]$Arguments) {
  $result = & powercfg.exe @Arguments 2>&1
  if ($LASTEXITCODE -ne 0) { throw "powercfg failed: $result" }
  return ($result -join "`n")
}

if ($Action -in @('monitors-off', 'monitors-on', 'keep-awake')) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AarvisPower {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint flags);
}
"@
  if ($Action -eq 'keep-awake') {
    if ([AarvisPower]::SetThreadExecutionState([uint32]2147483649) -eq 0) { throw 'Could not keep the PC awake.' }
    try {
      [Console]::Out.WriteLine('ready')
      [Console]::Out.Flush()
      [void][Console]::In.ReadLine()
    } finally {
      [void][AarvisPower]::SetThreadExecutionState([uint32]2147483648)
    }
  } else {
    $result = [UIntPtr]::Zero
    $setting = if ($Action -eq 'monitors-off') { 2 } else { -1 }
    $sent = [AarvisPower]::SendMessageTimeout([IntPtr]0xffff, 0x112, [UIntPtr]0xf170, [IntPtr]$setting, 2, 3000, [ref]$result)
    if ($sent -eq [IntPtr]::Zero) { throw 'Windows did not acknowledge the monitor power command.' }
  }
  exit
}

if ($Action -eq 'low' -and -not (Test-Path $stateFile)) {
  $active = Invoke-PowerCfg @('/getactivescheme')
  $match = [regex]::Match($active, '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
  if (-not $match.Success) { throw 'Could not identify the active Windows power plan.' }
  New-Item -ItemType Directory -Force (Split-Path $stateFile) | Out-Null
  @{ scheme = $match.Value } | ConvertTo-Json | Set-Content -Path $stateFile -Encoding UTF8
}

if (-not (Test-Path $stateFile)) { throw 'No saved Aarvis power plan was found.' }
$saved = Get-Content $stateFile -Raw | ConvertFrom-Json
if ($saved.scheme -notmatch '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$') { throw 'The saved Windows power plan is invalid.' }
if ($Action -eq 'low') {
  Invoke-PowerCfg @('/setactive', 'a1841308-3541-4fab-bc81-f71556f20b4a') | Out-Null
} else {
  # If Power Saver was already selected, use Balanced for demanding requests.
  $scheme = if ($Action -eq 'normal' -and $saved.scheme -eq 'a1841308-3541-4fab-bc81-f71556f20b4a') {
    '381b4222-f694-41f0-9685-ff5bb260df2e'
  } else { $saved.scheme }
  Invoke-PowerCfg @('/setactive', $scheme) | Out-Null
  if ($Action -eq 'restore') { Remove-Item $stateFile -Force }
}
