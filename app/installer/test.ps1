<#
Install, update and remove na-hook Studio silently, and check what stays behind.
  pwsh app/installer/test.ps1 -Setup <NaHookStudio-Setup-x.y.z.exe>
Everything goes to a temporary folder and home, except the entry in Windows' list of installed apps:
it refuses to run where na-hook Studio is already installed.
#>
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C0B7C0E-3E0B-4C43-9B0C-6E3B0B8C1D57}_is1'
if (Test-Path $key) { throw 'na-hook Studio is installed here: not testing over it' }

$temp = Join-Path ([IO.Path]::GetTempPath()) "na-hook-setup-$PID"
$dir = Join-Path $temp 'Trò chơi & bạn'
$home2 = Join-Path $temp 'home'
$data = Join-Path $home2 'AppData\Local\na-hook-studio'
New-Item -ItemType Directory -Force $dir, (Join-Path $home2 '.cursor'), (Join-Path $home2 '.gemini'), (Join-Path $home2 'AppData\Local'), (Join-Path $home2 'AppData\Roaming') | Out-Null
# Windows finds AppData and the Start menu through USERPROFILE too, so only the uninstall entry is the real one.
$otherNode = (Get-Command node -ErrorAction SilentlyContinue).Source
$env:USERPROFILE = $home2; $env:HOME = $home2
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
Get-ChildItem env: | Where-Object Name -match '^(DOTNET|NA_HOOK)' | ForEach-Object { Remove-Item "env:$($_.Name)" }

function Check([string]$What, [bool]$Ok) { if (-not $Ok) { throw "FAILED: $What" }; Write-Host "ok - $What" }
function Run([string]$File, [string[]]$Arguments) {
  $process = Start-Process $File $Arguments -PassThru
  if (-not $process.WaitForExit(300000)) { $process.Kill(); throw "$File did not finish" }
  $process.ExitCode
}
$silent = '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'
$runtime = Join-Path $dir 'runtime'
$node = Join-Path $runtime 'node\node.exe'
$agent = $app = $null
try {
  & (Join-Path $PSScriptRoot 'test-guard.ps1') -Setup $Setup
  Check 'installs' ((Run $Setup ($silent + "/DIR=`"$dir`"" + "/LOG=`"$temp\install.log`"")) -eq 0)
  $version = (Get-Content (Join-Path $runtime 'current.json') -Raw | ConvertFrom-Json).version
  Check "current version is $version, registered for uninstalling" ((Get-ItemProperty $key).DisplayVersion -eq $version)
  Check 'na-hook runs with the bundled Node' ((& $node (Join-Path $runtime "versions\$version\bin\na-hook.js") --version | Out-String) -match [regex]::Escape($version))

  # Without .NET on PATH or in the environment: the app brings its own.
  $app = Start-Process (Join-Path $dir 'app\NaHookStudio.exe') -PassThru
  for ($i = 0; $i -lt 120 -and -not $app.HasExited -and $app.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 500; $app.Refresh() }
  Check 'the app opens its window' (-not $app.HasExited -and $app.MainWindowHandle -ne 0)
  for ($i = 0; $i -lt 60 -and -not (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id) AND Name='node.exe'"); $i++) { Start-Sleep -Milliseconds 500 }
  $server = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($app.Id) AND Name='node.exe'"
  Check 'and starts its own na-hook' ($server.ExecutablePath -eq $node)
  Check 'its data is in the temporary home' (Test-Path $data)
  Check 'the installer stops while the app is open' ((Run $Setup $silent) -ne 0)

  # As the app does it: the installer starts first, then the app closes.
  $update = Start-Process $Setup ($silent + '/UPDATE=1' + "/LOG=`"$temp\in-app.log`"") -PassThru
  $null = $update.Handle   # keeps the exit code readable
  Start-Sleep 5
  Check 'an update started by the app waits for it' (-not $update.HasExited -and -not $app.HasExited)
  $app.CloseMainWindow() | Out-Null
  Check 'the app closes' ($app.WaitForExit(20000))
  Check 'and leaves no process' (-not (Get-Process -Id $server.ProcessId -ErrorAction SilentlyContinue))
  Check 'the update is installed' ($update.WaitForExit(300000) -and $update.ExitCode -eq 0)
  $program = Join-Path $dir 'app\NaHookStudio.exe'
  $app = $null
  for ($i = 0; $i -lt 120 -and -not ($app -and $app.MainWindowHandle -ne 0); $i++) { Start-Sleep -Milliseconds 500; $app = Get-Process NaHookStudio -ErrorAction SilentlyContinue | Where-Object Path -eq $program | Select-Object -First 1 }
  Check 'and the app is open again' ($app -and $app.MainWindowHandle -ne 0)
  $app.CloseMainWindow() | Out-Null
  Check 'it closes again' ($app.WaitForExit(20000))

  # An agent keeps na-hook open during an update that also brings another Node.
  $bundled = (Get-Item $node).VersionInfo.FileVersion
  if (-not $otherNode -or (Get-Item $otherNode).VersionInfo.FileVersion -eq $bundled) { throw 'this test needs another version of Node on PATH' }
  Copy-Item $otherNode $node
  $older = (Get-Item $node).VersionInfo.FileVersion
  $mcp = Join-Path $runtime 'mcp.js'
  $start = [Diagnostics.ProcessStartInfo]::new($node, "`"$mcp`"")
  $start.RedirectStandardInput = $start.RedirectStandardOutput = $true; $start.UseShellExecute = $false
  $agent = [Diagnostics.Process]::Start($start)
  $agent.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}')
  Check 'an agent can start the MCP server' ($agent.StandardOutput.ReadLine() -match '"id":1')
  $held = [IO.File]::Open($mcp, 'Open', 'Read', 'Read')   # cannot be replaced: the update stops after it has brought the new Node
  Check 'an update that cannot finish says so' ((Run $Setup ($silent + "/LOG=`"$temp\stopped.log`"")) -ne 0)
  $held.Close()
  Check 'and gives agents their Node back' ((Get-Item $node).VersionInfo.FileVersion -eq $older -and -not (Get-ChildItem (Split-Path $node) -Filter '*.na-hook-old-*'))
  Check 'updates while an agent is running' ((Run $Setup ($silent + "/LOG=`"$temp\update.log`"")) -eq 0)
  Check 'the new Node is in place, the running one set aside' ((Get-Item $node).VersionInfo.FileVersion -eq $bundled -and (Get-ChildItem (Split-Path $node) -Filter '*.na-hook-old-*'))
  Check 'the agent was not stopped' (-not $agent.HasExited)
  $agent.StandardInput.WriteLine('{"jsonrpc":"2.0","id":2,"method":"ping"}')
  Check 'and still answers' ($agent.StandardOutput.ReadLine() -match '"id":2')
  $agent.StandardInput.Close(); if (-not $agent.WaitForExit(10000)) { $agent.Kill(); $agent.WaitForExit() }

  $entry = { param($command, $arguments) @{ keep = 1; mcpServers = @{ 'na-hook' = @{ command = $command; args = $arguments } } } | ConvertTo-Json -Depth 5 }
  $cursor = Join-Path $home2 '.cursor\mcp.json'; $gemini = Join-Path $home2 '.gemini\settings.json'
  & $entry $node @($mcp) | Set-Content $cursor
  & $entry 'npx' @('na-hook') | Set-Content $gemini
  $other = Get-Content $gemini -Raw
  Check 'uninstalls' ((Run (Join-Path $dir 'unins000.exe') $silent) -eq 0)
  for ($i = 0; $i -lt 40 -and (Test-Path $dir); $i++) { Start-Sleep -Milliseconds 500 }   # the uninstaller removes itself last
  Check 'nothing is left in the folder' (-not (Test-Path $dir))
  Check 'nor in Windows or in the app data' (-not (Test-Path $key) -and -not (Test-Path $data))
  $left = Get-Content $cursor -Raw | ConvertFrom-Json
  Check 'the agent that used the app is disconnected, keeping its other settings' ($left.keep -eq 1 -and -not $left.mcpServers.'na-hook')
  Check 'an agent with another na-hook is untouched' ((Get-Content $gemini -Raw) -eq $other)
} catch {
  Get-ChildItem $temp -Filter *.log -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "--- $($_.Name)"; Get-Content $_ -Tail 25 | Write-Host }
  throw
} finally {
  foreach ($process in $app, $agent) { if ($process -and -not $process.HasExited) { $process.Kill($true); $process.WaitForExit() } }
  if (Test-Path $key) { Run (Join-Path $dir 'unins000.exe') $silent | Out-Null; Start-Sleep 3 }
  Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
}
