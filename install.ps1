# na-frida installer (Windows PowerShell)
# One-liner (sau khi host repo len GitHub):
#   iex (irm https://raw.githubusercontent.com/<YOU>/na-frida/main/install.ps1)
$ErrorActionPreference = "Stop"

# ---- SUA 2 DONG NAY 1 LAN ------------------------------------------
$REPO    = "ngocanh0202/na-frida"   # GitHub owner/repo cua ban (PHAI la repo Public)
$ZIP_URL = ""                        # (tu chon) URL zip truc tiep, ghi che $REPO
# ---------------------------------------------------------------------

try { node --version | Out-Null } catch { throw "Node.js 18+ chua co. Cai tu https://nodejs.org roi chay lai." }

# 1) tim URL zip trong Release moi nhat
if (-not $ZIP_URL) {
    Write-Host "Dang tim Release moi nhat cua $REPO ..."
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$REPO/releases/latest" `
                             -Headers @{ "User-Agent" = "na-frida-installer" }
    $asset = $rel.assets | Where-Object { $_.name -eq "na-frida.zip" } | Select-Object -First 1
    if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -like "na-frida*.zip" } | Select-Object -First 1 }
    if (-not $asset) { throw "Khong tim thay asset .zip trong Release moi nhat cua $REPO." }
    $ZIP_URL = $asset.browser_download_url
}
Write-Host "Dang tai: $ZIP_URL"

# 2) giai nut vao thu muc tam, sau do copy vao thu muc cai dat on dinh
$INSTALL = Join-Path $env:LOCALAPPDATA "na-frida"
$tmp = Join-Path $env:TEMP ("na-frida-" + [guid]::NewGuid().ToString("N"))
$ex   = Join-Path $tmp "extract"
New-Item -ItemType Directory -Force -Path $ex | Out-Null
Invoke-WebRequest -Uri $ZIP_URL -OutFile (Join-Path $tmp "na-frida.zip")
Expand-Archive -Path (Join-Path $tmp "na-frida.zip") -DestinationPath $ex -Force

if (Test-Path (Join-Path $ex "package.json")) { $src = $ex }
else {
    $sub = Get-ChildItem -Path $ex -Directory | Where-Object { Test-Path (Join-Path $_.FullName "package.json") } | Select-Object -First 1
    if (-not $sub) { throw "Khong tim thay package.json sau khi giai nut." }
    $src = $sub.FullName
}

New-Item -ItemType Directory -Force -Path $INSTALL | Out-Null
Copy-Item -Path (Join-Path $src "*") -Destination $INSTALL -Recurse -Force

# 3) cai frida + thuvien TRONG thu muc do
Write-Host "Dang cai frida + thuvien (lan dau co the mat mot phut) ..."
Push-Location $INSTALL
try { & npm install --no-audit --no-fund } finally { Pop-Location }

# 4) tao shim lenh `na-frida` vao %APPDATA%\npm (da co trong PATH khi cai Node chinh hang)
$nodeBin = (Get-Command node).Source
$shimDir = Join-Path $env:APPDATA "npm"
New-Item -ItemType Directory -Force -Path $shimDir | Out-Null
$shim    = Join-Path $shimDir "na-frida.cmd"
Set-Content -Path $shim -Value ('@echo off' + "`r`n" + '"' + $nodeBin + '" "' + (Join-Path $INSTALL 'bin\na-frida.js') + '" %*')

$userPath = [Environment]::GetEnvironmentVariable("Path","User")
if (($userPath -split ';') -notcontains $shimDir) {
    [Environment]::SetEnvironmentVariable("Path", ($userPath.TrimEnd(';') + ';' + $shimDir), "User")
    Write-Host "Da them '$shimDir' vao PATH. Mo terminal MOI de lenh co hieu luc." -ForegroundColor Yellow
}

Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "Da cai na-frida thanh cong vao: $INSTALL" -ForegroundColor Green
Write-Host "Thuc thu (mo terminal moi neu can):  na-frida"
