param(
  [Parameter(Mandatory = $true)][ValidateSet('sleep', 'wake', 'which')][string]$Action,
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$layoutFile = Join-Path (Join-Path $Root '.aarvis') 'display-layout.json'

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class Disp {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra;
    public int dmFields;
    public int dmPositionX, dmPositionY;
    public int dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency, dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct DISPLAY_DEVICE {
    public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
    public int StateFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public struct MONITORINFOEX {
    public int cbSize;
    public int l, t, r, b, wl, wt, wr, wb;
    public int dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice;
  }

  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern bool EnumDisplayDevices(string device, int index, ref DISPLAY_DEVICE dd, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern int ChangeDisplaySettingsEx(string device, ref DEVMODE dm, IntPtr hwnd, int flags, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern int ChangeDisplaySettingsEx(string device, IntPtr dm, IntPtr hwnd, int flags, IntPtr param);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("user32.dll")] public static extern int SetDisplayConfig(uint n, IntPtr p, uint m, IntPtr q, uint flags);

  public class Item { public string Name; public int X; public int Y; public int W; public int H; public bool Primary; }

  public static List<Item> Attached() {
    var list = new List<Item>();
    for (int i = 0; ; i++) {
      var dd = new DISPLAY_DEVICE(); dd.cb = Marshal.SizeOf(dd);
      if (!EnumDisplayDevices(null, i, ref dd, 0)) break;
      if ((dd.StateFlags & 1) == 0) continue;
      var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(dm);
      if (!EnumDisplaySettings(dd.DeviceName, -1, ref dm)) continue;
      list.Add(new Item { Name = dd.DeviceName, X = dm.dmPositionX, Y = dm.dmPositionY, W = dm.dmPelsWidth, H = dm.dmPelsHeight, Primary = (dd.StateFlags & 4) != 0 });
    }
    return list;
  }

  public static string DeviceOfWindow(IntPtr hwnd) {
    var mi = new MONITORINFOEX(); mi.cbSize = Marshal.SizeOf(mi);
    IntPtr mon = MonitorFromWindow(hwnd, 2);
    return GetMonitorInfo(mon, ref mi) ? mi.szDevice : null;
  }

  static void Place(string name, int x, int y, bool primary) {
    var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(dm);
    EnumDisplaySettings(name, -1, ref dm);
    dm.dmFields = 0x20; // DM_POSITION
    dm.dmPositionX = x; dm.dmPositionY = y;
    int flags = 0x1 | 0x10000000; // CDS_UPDATEREGISTRY | CDS_NORESET
    if (primary) flags |= 0x10;   // CDS_SET_PRIMARY
    ChangeDisplaySettingsEx(name, ref dm, IntPtr.Zero, flags, IntPtr.Zero);
  }

  // Positions every display from the given layout (name, x, y, primary) and applies the change once.
  public static void Apply(List<Item> layout) {
    foreach (var item in layout) if (item.Primary) Place(item.Name, item.X, item.Y, true);
    foreach (var item in layout) if (!item.Primary) Place(item.Name, item.X, item.Y, false);
    ChangeDisplaySettingsEx(null, IntPtr.Zero, IntPtr.Zero, 0, IntPtr.Zero);
  }
}
"@

function Get-Layout { [Disp]::Attached() | ForEach-Object { [pscustomobject]@{ Name = $_.Name; X = $_.X; Y = $_.Y; W = $_.W; H = $_.H; Primary = $_.Primary } } }

function ConvertTo-Items($rows) {
  $list = New-Object 'System.Collections.Generic.List[Disp+Item]'
  foreach ($r in $rows) {
    $item = New-Object 'Disp+Item'
    $item.Name = $r.Name; $item.X = [int]$r.X; $item.Y = [int]$r.Y; $item.W = [int]$r.W; $item.H = [int]$r.H; $item.Primary = [bool]$r.Primary
    $list.Add($item)
  }
  return , $list
}

function Get-AarvisDisplay {
  # The Aarvis app window has the page title exactly; ordinary Chrome tabs end with "- Google Chrome" and are ignored.
  $window = Get-Process chrome -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match '^Aarvis( AI| —|$)' } | Select-Object -First 1
  if ($window) { return [Disp]::DeviceOfWindow($window.MainWindowHandle) }
  return $null
}

switch ($Action) {
  'which' {
    Get-Layout | Format-Table -AutoSize | Out-String | Write-Output
    "Aarvis window is on: $(Get-AarvisDisplay)"
  }
  'sleep' {
    New-Item -ItemType Directory -Force (Split-Path $layoutFile) | Out-Null
    $layout = @(Get-Layout)
    # Remember the real layout only once, so a second Sleep never overwrites it with the reduced one.
    if (-not (Test-Path $layoutFile)) { $layout | ConvertTo-Json | Set-Content -Path $layoutFile -Encoding UTF8 }
    $keep = Get-AarvisDisplay
    if (-not ($layout | Where-Object { $_.Name -eq $keep })) { $keep = ($layout | Where-Object { $_.Primary } | Select-Object -First 1).Name }
    $keepItem = $layout | Where-Object { $_.Name -eq $keep } | Select-Object -First 1
    if (-not $keepItem.Primary) {
      # Make the kept display the primary one (at 0,0) and shift the others, so "PC screen only" keeps it.
      $moved = foreach ($d in $layout) {
        [pscustomobject]@{ Name = $d.Name; X = $d.X - $keepItem.X; Y = $d.Y - $keepItem.Y; W = $d.W; H = $d.H; Primary = ($d.Name -eq $keep) }
      }
      [Disp]::Apply((ConvertTo-Items $moved))
      Start-Sleep -Milliseconds 800
    }
    [void][Disp]::SetDisplayConfig(0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0x81) # internal only
    "kept $keep"
  }
  'wake' {
    [void][Disp]::SetDisplayConfig(0, [IntPtr]::Zero, 0, [IntPtr]::Zero, 0x84) # extend
    Start-Sleep -Seconds 3
    if (Test-Path $layoutFile) {
      $saved = Get-Content $layoutFile -Raw | ConvertFrom-Json
      $names = @(Get-Layout | ForEach-Object { $_.Name })
      $rows = @($saved | Where-Object { $names -contains $_.Name })
      if ($rows.Count -gt 0) { [Disp]::Apply((ConvertTo-Items $rows)) }
      Remove-Item $layoutFile -Force
    }
    'restored'
  }
}
