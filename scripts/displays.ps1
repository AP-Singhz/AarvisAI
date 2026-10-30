param(
  [Parameter(Mandatory = $true)][ValidateSet('sleep', 'wake', 'which')][string]$Action,
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$stateFile = Join-Path (Join-Path $Root '.aarvis') 'sleep-state.json'

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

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
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, int flags);
  [DllImport("user32.dll", CharSet = CharSet.Ansi)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l, t, r, b; }
  delegate bool EnumProc(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr param);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, int flags, IntPtr extra);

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

  // The Aarvis app window has the page title exactly; ordinary browser tabs end with "- Google Chrome" and are ignored.
  public static IntPtr FindAarvis() {
    IntPtr found = IntPtr.Zero;
    var pattern = new System.Text.RegularExpressions.Regex("^Aarvis( AI| \u2014|$)");
    EnumWindows((hwnd, p) => {
      if (!IsWindowVisible(hwnd)) return true;
      var cls = new StringBuilder(256); GetClassName(hwnd, cls, cls.Capacity);
      if (cls.ToString() != "Chrome_WidgetWin_1") return true;
      var title = new StringBuilder(512); GetWindowText(hwnd, title, title.Capacity);
      if (!pattern.IsMatch(title.ToString())) return true;
      found = hwnd; return false;
    }, IntPtr.Zero);
    return found;
  }

  // True when the window fills its whole monitor (fullscreen, not just maximized with a taskbar and title bar).
  public static bool CoversMonitor(IntPtr hwnd) {
    var mi = new MONITORINFOEX(); mi.cbSize = Marshal.SizeOf(mi);
    RECT r;
    if (!GetMonitorInfo(MonitorFromWindow(hwnd, 2), ref mi) || !GetWindowRect(hwnd, out r)) return false;
    return r.l <= mi.l && r.t <= mi.t && r.r >= mi.r && r.b >= mi.b && !IsIconic(hwnd);
  }

  // Brings the window forward and presses F11, the browser's own fullscreen toggle.
  public static void ToggleFullscreen(IntPtr hwnd) {
    if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
    keybd_event(0x12, 0, 0, IntPtr.Zero); keybd_event(0x12, 0, 2, IntPtr.Zero); // a tap of Alt lets this process take focus
    SetForegroundWindow(hwnd);
    System.Threading.Thread.Sleep(250);
    keybd_event(0x7A, 0, 0, IntPtr.Zero); keybd_event(0x7A, 0, 2, IntPtr.Zero);
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PHYSICAL_MONITOR { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string d; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct MONITORINFOEXW { public int cbSize; public int l, t, r, b, wl, wt, wr, wb; public int dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc cb, IntPtr param);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetMonitorInfoW")] static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFOEXW info);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr monitor, out uint count);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr monitor, uint count, [Out] PHYSICAL_MONITOR[] list);
  [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr h, byte code, uint value);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out uint current, out uint maximum);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint count, PHYSICAL_MONITOR[] list);

  // Sends a DDC/CI power command (VCP 0xD6: 1 = on, 4 = standby) to the monitor behind a display.
  // The Windows display layout is left untouched, so nothing on the desktop moves.
  public static bool SetPower(string device, uint mode) {
    bool done = false;
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, dc, r, p) => {
      var mi = new MONITORINFOEXW(); mi.cbSize = Marshal.SizeOf(mi);
      if (!GetMonitorInfoW(m, ref mi) || mi.szDevice != device) return true;
      uint n; if (!GetNumberOfPhysicalMonitorsFromHMONITOR(m, out n) || n == 0) return false;
      var list = new PHYSICAL_MONITOR[n];
      if (GetPhysicalMonitorsFromHMONITOR(m, n, list)) {
        done = true;
        try {
          foreach (var pm in list) {
            bool success = false;
            for (int attempt = 0; attempt < 5 && !success; attempt++) {
              success = SetVCPFeature(pm.h, 0xD6, mode);
              if (mode == 1) {
                System.Threading.Thread.Sleep(500);
                uint current, maximum;
                success = success && GetVCPFeatureAndVCPFeatureReply(pm.h, 0xD6, IntPtr.Zero, out current, out maximum) && current == 1;
              }
              if (!success) System.Threading.Thread.Sleep(500);
            }
            done = done && success;
          }
        } finally {
          DestroyPhysicalMonitors(n, list);
        }
      }
      return false;
    }, IntPtr.Zero);
    return done;
  }
}
"@

function Get-AarvisDisplay {
  $hwnd = [Disp]::FindAarvis()
  if ($hwnd -ne [IntPtr]::Zero) { return [Disp]::DeviceOfWindow($hwnd) }
  return $null
}

[void][Disp]::SetProcessDPIAware()

switch ($Action) {
  'which' {
    [Disp]::Attached() | Format-Table Name, X, Y, W, H, Primary -AutoSize | Out-String | Write-Output
    "Aarvis window is on: $(Get-AarvisDisplay)"
  }
  'sleep' {
    New-Item -ItemType Directory -Force (Split-Path $stateFile) | Out-Null
    $hwnd = [Disp]::FindAarvis()
    $keep = Get-AarvisDisplay
    $all = @([Disp]::Attached() | ForEach-Object { $_.Name })
    if (-not $keep) { $keep = @([Disp]::Attached() | Where-Object { $_.Primary } | ForEach-Object { $_.Name })[0] }
    $state = if (Test-Path $stateFile) { Get-Content $stateFile -Raw | ConvertFrom-Json } else { $null }
    $fullscreen = [bool]($state -and $state.fullscreen)
    # Only the Aarvis window changes: it goes fullscreen where it already is.
    if ($hwnd -ne [IntPtr]::Zero -and -not [Disp]::CoversMonitor($hwnd)) {
      [Disp]::ToggleFullscreen($hwnd)
      $fullscreen = $true
    }
    $off = @($all | Where-Object { $_ -ne $keep })
    [pscustomobject]@{ keep = $keep; off = $off; fullscreen = $fullscreen } | ConvertTo-Json | Set-Content -Path $stateFile -Encoding UTF8
    Start-Sleep -Milliseconds 400
    $failed = @()
    foreach ($name in $off) { if (-not [Disp]::SetPower($name, 4)) { $failed += $name } }
    if ($failed.Count -gt 0) { throw "Could not switch off: $($failed -join ', '). Sleep state was kept so Wake can retry." }
    "kept $keep"
  }
  'wake' {
    $state = if (Test-Path $stateFile) { Get-Content $stateFile -Raw | ConvertFrom-Json } else { $null }
    $targets = @(@([Disp]::Attached() | ForEach-Object { $_.Name }) + @($state.off) | Where-Object { $_ } | Select-Object -Unique)
    $failed = @()
    foreach ($name in $targets) { if (-not [Disp]::SetPower($name, 1)) { $failed += $name } }
    if ($failed.Count -gt 0) { throw "Could not confirm power-on for: $($failed -join ', '). Sleep state was kept; try Wake again or use the monitor's power button." }
    if ($state -and $state.fullscreen) {
      $hwnd = [Disp]::FindAarvis()
      if ($hwnd -ne [IntPtr]::Zero -and [Disp]::CoversMonitor($hwnd)) { [Disp]::ToggleFullscreen($hwnd) }
    }
    if (Test-Path $stateFile) { Remove-Item $stateFile -Force }
    'restored'
  }
}
