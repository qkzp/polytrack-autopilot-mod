# Re-applies the autopilot mod to PolyTrack (run after a game update, or to reinstall).
# Usage: right-click > Run with PowerShell, or double-click repatch.cmd
# Needs Node.js (for npx @electron/asar). PolyTrack must be closed.
$ErrorActionPreference = "Stop"
$mod  = $PSScriptRoot
$game = Split-Path $mod -Parent
$res  = Join-Path $game "resources"
$asar = Join-Path $res "app.asar"
$orig = Join-Path $res "app.asar.original"
$tmp  = Join-Path $env:TEMP ("polytrack-mod-" + [guid]::NewGuid())

if (Get-Process PolyTrack -ErrorAction SilentlyContinue) { Write-Host "Close PolyTrack first, then run this again." -ForegroundColor Yellow; exit 1 }
if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { Write-Host "Node.js is needed (https://nodejs.org)." -ForegroundColor Yellow; exit 1 }

# Pick the clean source: if app.asar isn't patched, it's a fresh game (e.g. after an update) and becomes the new original.
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  npx --yes @electron/asar extract $asar "$tmp\current"
  if ($LASTEXITCODE -ne 0) { throw "couldn't unpack app.asar" }
  $patched = Select-String -Path "$tmp\current\main.bundle.js" -Pattern "__apOnCreate" -SimpleMatch -Quiet
  if ($patched) {
    if (-not (Test-Path $orig)) { throw "app.asar is already patched and there's no app.asar.original to start from." }
    Write-Host "app.asar is already patched; re-patching from app.asar.original"
    npx --yes @electron/asar extract $orig "$tmp\app"
    if ($LASTEXITCODE -ne 0) { throw "couldn't unpack app.asar.original" }
  } else {
    Write-Host "app.asar is a clean game; saving it as app.asar.original"
    Copy-Item $asar $orig -Force
    Move-Item "$tmp\current" "$tmp\app"
  }

  node "$mod\patch.js" "$tmp\app"
  if ($LASTEXITCODE -ne 0) { throw "patch failed (see message above). The game is unchanged." }

  npx --yes @electron/asar pack "$tmp\app" "$tmp\app.asar"
  if ($LASTEXITCODE -ne 0) { throw "couldn't repack" }
  Copy-Item "$tmp\app.asar" $asar -Force
  Write-Host "Done. Autopilot mod installed." -ForegroundColor Green
} catch {
  Write-Host ("Error: " + $_.Exception.Message) -ForegroundColor Red
  exit 1
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
