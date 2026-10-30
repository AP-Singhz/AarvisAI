# Creates the Aarvis icon and Desktop shortcuts. Run once: powershell -ExecutionPolicy Bypass -File scripts\install-shortcuts.ps1
Add-Type -AssemblyName System.Drawing

$here = $PSScriptRoot
$iconPath = Join-Path $here 'aarvis.ico'

if (-not (Test-Path $iconPath)) {
  $size = 256
  $bitmap = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bitmap)
  $g.SmoothingMode = 'AntiAlias'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.Clear([System.Drawing.Color]::FromArgb(4, 11, 18))
  $cyan = [System.Drawing.Color]::FromArgb(102, 228, 220)
  $ring = New-Object System.Drawing.Pen $cyan, 10
  $g.DrawEllipse($ring, 24, 24, 208, 208)
  $thin = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(120, 102, 228, 220)), 3
  $g.DrawEllipse($thin, 52, 52, 152, 152)
  $font = New-Object System.Drawing.Font 'Segoe UI', 108, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $format = New-Object System.Drawing.StringFormat
  $format.Alignment = 'Center'
  $format.LineAlignment = 'Center'
  $g.DrawString('A', $font, (New-Object System.Drawing.SolidBrush $cyan), (New-Object System.Drawing.RectangleF 0, 6, $size, $size), $format)
  $g.Dispose()

  $png = New-Object System.IO.MemoryStream
  $bitmap.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $png.ToArray()
  $out = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $out
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
  $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$bytes.Length); $w.Write([uint32]22)
  $w.Write($bytes)
  [System.IO.File]::WriteAllBytes($iconPath, $out.ToArray())
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell

function New-Shortcut($folderPath, $name, $script, $description, $extraArgs = '') {
  $link = $shell.CreateShortcut((Join-Path $folderPath "$name.lnk"))
  $link.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
  $link.Arguments = ('"' + (Join-Path $here $script) + '" ' + $extraArgs).Trim()
  $link.WorkingDirectory = Split-Path -Parent $here
  $link.IconLocation = $iconPath
  $link.Description = $description
  $link.Save()
  Write-Output "Created $name in $folderPath"
}

New-Shortcut $desktop 'Aarvis AI' 'launch.vbs' 'Start Aarvis AI and open it in its own window'

# Watchdog: at login and every 5 minutes, start Ollama and Aarvis in the background if they are not healthy.
# A healthy instance is reused, so this never creates duplicates. Runs as the signed-in user; no admin rights needed.
$taskName = 'Aarvis AI watchdog'
$action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\wscript.exe') `
  -Argument ('"' + (Join-Path $here 'launch.vbs') + '" background') -WorkingDirectory (Split-Path -Parent $here)
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$atLogon.Delay = 'PT30S'
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($atLogon, $repeat) -Settings $settings `
  -Principal $principal -Description 'Keeps Aarvis AI and Ollama running. Remove with: Unregister-ScheduledTask "Aarvis AI watchdog"' -Force | Out-Null
Write-Output "Registered scheduled task '$taskName' (at login + every 5 minutes)"

# The watchdog replaces the older Startup-folder shortcut.
$legacy = Join-Path ([Environment]::GetFolderPath('Startup')) 'Aarvis AI (background).lnk'
if (Test-Path $legacy) { Remove-Item $legacy; Write-Output 'Removed the old Startup shortcut (replaced by the watchdog)' }
