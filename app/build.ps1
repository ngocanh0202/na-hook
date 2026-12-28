<#
Assemble na-hook Studio: <Out>\app (the window) and <Out>\runtime (Node, na-hook, the MCP entry point).
  pwsh app/build.ps1                 everything into app/dist
  pwsh app/build.ps1 -RuntimeOnly    only the runtime
#>
param([string]$Out = (Join-Path $PSScriptRoot 'dist'), [switch]$RuntimeOnly, [switch]$AppOnly)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Node LTS for win-x64, checked against this hash. Change both together, then run the whole test suite with it.
$NodeVersion = '26.15.1'
$NodeSha256 = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'

$repo = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$Out = [IO.Path]::GetFullPath($Out)
$marker = Join-Path $Out '.na-hook-dist'

function Invoke-Checked([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit $LASTEXITCODE)" }
}
function Clear-Part([string]$Name) {
  $dir = Join-Path $Out $Name
  if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
  New-Item -ItemType Directory -Force $dir | Out-Null
  $dir
}

if ((Test-Path $Out) -and -not (Test-Path $marker) -and (Get-ChildItem $Out -Force | Select-Object -First 1)) {
  throw "$Out was not made by this script: choose an empty folder"
}
New-Item -ItemType Directory -Force $Out | Out-Null
Set-Content $marker 'Made by app/build.ps1. It may be deleted and built again.'

if (-not $AppOnly) {
  $cache = Join-Path $PSScriptRoot '.cache'
  $name = "node-v$NodeVersion-win-x64"
  $zip = Join-Path $cache "$name.zip"
  New-Item -ItemType Directory -Force $cache | Out-Null
  if (-not (Test-Path $zip)) { Invoke-WebRequest "https://nodejs.org/dist/v$NodeVersion/$name.zip" -OutFile $zip }
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $NodeSha256) { Remove-Item $zip; throw "$name.zip has another SHA-256 than expected; run again" }
  $node = Join-Path $cache $name
  if (-not (Test-Path (Join-Path $node 'npm.cmd'))) { Expand-Archive $zip $cache -Force }

  $runtime = Clear-Part 'runtime'
  New-Item -ItemType Directory (Join-Path $runtime 'node') | Out-Null
  Copy-Item (Join-Path $node 'node.exe'), (Join-Path $node 'LICENSE') (Join-Path $runtime 'node')
  Copy-Item (Join-Path $PSScriptRoot 'runtime\mcp.js') $runtime
  $target = Join-Path $runtime "versions\$version"
  New-Item -ItemType Directory $target | Out-Null
  foreach ($item in 'bin', 'src', 'package.json', 'package-lock.json', 'LICENSE', 'THIRD-PARTY.md') { Copy-Item (Join-Path $repo $item) $target -Recurse }
  Get-ChildItem $target -Recurse -Directory -Filter '__pycache__' | Remove-Item -Recurse -Force
  $path = $env:PATH
  try {
    $env:PATH = "$node;$path"   # install scripts must run with the Node that ships
    Push-Location $target
    Invoke-Checked 'npm ci' { & (Join-Path $node 'npm.cmd') ci --omit=dev --no-audit --no-fund --loglevel=error }
  } finally { Pop-Location; $env:PATH = $path }
  Set-Content (Join-Path $runtime 'current.json') (@{ version = $version } | ConvertTo-Json -Compress)   # last: names a complete version
  Write-Host "runtime: na-hook $version, Node $NodeVersion"
}

if (-not $RuntimeOnly) {
  $app = Clear-Part 'app'
  Invoke-Checked 'dotnet publish' {
    dotnet publish (Join-Path $PSScriptRoot 'src\NaHook.Studio\NaHook.Studio.csproj') -c Release -f net10.0-windows10.0.19041.0 -r win-x64 --self-contained "-p:ApplicationDisplayVersion=$version" -o $app --nologo -v quiet
  }
  Write-Host "app: $(Join-Path $app 'NaHookStudio.exe')"
}
