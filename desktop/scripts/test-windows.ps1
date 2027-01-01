# Installs the last Electron version, updates it to this build the way its own
# updater would, then checks the result, a second update, and the uninstaller.
#   pwsh desktop/scripts/test-windows.ps1 <setup.exe>
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
$failed = 0
function Check($what, $ok) { if ($ok) { Write-Host "  ok    $what" } else { Write-Host "  FAIL  $what"; $script:failed++ } }
function Until($seconds, [scriptblock]$test) { foreach ($i in 1..($seconds * 2)) { if (& $test) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }
function Page { try { (Invoke-WebRequest http://127.0.0.1:47474/settings -TimeoutSec 2).StatusCode -eq 200 } catch { $false } }
function Hooks { Test-Path "$HOME\.claude\settings.json" -PathType Leaf }
function Memory($pattern) { $p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $pattern }; '{0:n0} MB in {1}' -f (($p | Measure-Object WorkingSetSize -Sum).Sum / 1MB), @($p).Count }
function Picture($name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = [Drawing.Bitmap]::new($b.Width, $b.Height)
  [Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $bmp.Save("$PWD\$name.png")
}
$env:CLAUDE_CONFIG_DIR = $null
# Never count this machine as an install.
New-Item -Force -ItemType Directory "$env:APPDATA\claude-rpc" | Out-Null
'{"community":{"enabled":false}}' | Set-Content "$env:APPDATA\claude-rpc\config.json"
$uninstallKeys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$old = "$uninstallKeys\8b2e458c-f530-5cb0-98c6-17174d18bc88"
$new = "$uninstallKeys\Claude RPC"
$dir = "$env:LOCALAPPDATA\Claude RPC"

Write-Host "`nElectron version"
Invoke-WebRequest https://github.com/rar-file/claude-rpc/releases/download/v2.0.4/claude-rpc-2.0.4-x64-setup.exe -OutFile old-setup.exe
Start-Process .\old-setup.exe '/S' -Wait
Check 'installed' (Test-Path $old)
$oldDir = (Get-ItemProperty 'HKCU:\Software\8b2e458c-f530-5cb0-98c6-17174d18bc88').InstallLocation
Write-Host "        in $oldDir, $('{0:n0} MB' -f ((Get-ChildItem $oldDir -Recurse | Measure-Object Length -Sum).Sum / 1MB))"
Start-Process "$oldDir\Claude RPC.exe"
Check 'opens its page' (Until 40 { Page })
Check 'set itself up' (Until 40 { Test-Path "$env:APPDATA\claude-rpc-dashboard\setup-done.json" })
Start-Sleep 5; Write-Host "        memory: $(Memory 'claude-rpc-dashboard')"
Picture electron
Get-Process 'Claude RPC' | Stop-Process -Force; Start-Sleep 2   # its updater quits the app first

Write-Host "`nUpdate to this build"
Start-Process $Setup '--updated', '/S', '--force-run' -Wait
Check 'new version installed' (Test-Path "$dir\Claude RPC.exe")
Check 'old version gone' (-not (Test-Path $old) -and -not (Test-Path $oldDir))
Check 'start menu shortcut' (Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Claude RPC.lnk")
Check 'app was started again' (Until 20 { Get-Process 'Claude RPC' -ErrorAction Ignore })
Check 'opens its page' (Until 40 { Page })
Check 'set itself up' (Until 40 { Test-Path "$env:APPDATA\com.archersimmons.claude-rpc\setup-done.json" })
Check 'hooks in Claude Code' (Hooks)
Check 'daemon running' (Until 20 { Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'claude-rpc.exe' -and $_.CommandLine -match 'daemon' } })
Start-Sleep 5; Write-Host "        memory: $(Memory 'Local\\Claude RPC\\Claude RPC|com\.archersimmons\.claude-rpc')"
Write-Host "        on disk: $('{0:n0} MB' -f ((Get-ChildItem $dir -Recurse | Measure-Object Length -Sum).Sum / 1MB))"
Picture rust

Write-Host "`nWindow"
function Window { (Get-Process 'Claude RPC' | Select-Object -First 1).MainWindowHandle -ne 0 }
Check 'is open' (Window)
(Get-Process 'Claude RPC').CloseMainWindow() | Out-Null
Check 'closing it hides it, and the app stays' ((Until 5 { -not (Window) }) -and (Get-Process 'Claude RPC' -ErrorAction Ignore))
Start-Process "$dir\Claude RPC.exe"
Check 'starting the app again shows it' (Until 10 { Window })
Check 'still one app' (@(Get-Process 'Claude RPC').Count -eq 1)

Write-Host "`nUpdate again while it is running"
$before = (Get-Process 'Claude RPC').Id
Start-Process $Setup '/S', '/UPDATE', '/R' -Wait
Check 'app was restarted' (Until 20 { $p = Get-Process 'Claude RPC' -ErrorAction Ignore; $p -and $p.Id -ne $before })
Check 'opens its page' (Until 40 { Page })
Check 'one app running' (@(Get-Process 'Claude RPC').Count -eq 1)

Write-Host "`nUninstall"
Start-Process "$dir\uninstall.exe" '/S' -Wait
Check 'gone' (Until 30 { -not (Test-Path "$dir\Claude RPC.exe") -and -not (Test-Path $new) })

Write-Host "`n$failed failed"
exit $failed
