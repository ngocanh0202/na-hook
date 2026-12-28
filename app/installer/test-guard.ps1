<#
Check that the installer runs without Windows' RedirectionGuard. Opens the wizard and closes it; installs nothing,
so it also runs where na-hook Studio is installed.
  pwsh app/installer/test-guard.ps1 -Setup <NaHookStudio-Setup-x.y.z.exe>
The app started from the wizard's last page inherits the guard, and then cannot use uv's Python: its folder is a junction (os error 448).
#>
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace NaHook -Name Policy -MemberDefinition @"
[DllImport("kernel32", SetLastError = true)] static extern bool GetProcessMitigationPolicy(IntPtr process, int policy, ref uint flags, IntPtr size);
public static uint RedirectionTrust(IntPtr process) {
  uint flags = 0;
  if (!GetProcessMitigationPolicy(process, 16, ref flags, (IntPtr)4)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  return flags;
}
"@

$process = Start-Process $Setup -PassThru
$wizard = $null
try {
  # The .exe unpacks the wizard, a .tmp, and starts it; the guard is set before its window opens.
  for ($i = 0; $i -lt 120 -and -not $process.HasExited -and -not ($wizard -and $wizard.MainWindowHandle -ne 0); $i++) {
    Start-Sleep -Milliseconds 500
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id) AND Name LIKE '%.tmp'"
    if ($child) { $wizard = Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue }
  }
  if (-not $wizard -or $wizard.MainWindowHandle -eq 0) { throw 'FAILED: the installer opens its wizard' }
  $flags = [NaHook.Policy]::RedirectionTrust($wizard.Handle)
  if ($flags -ne 0) { throw "FAILED: the installer runs without RedirectionGuard (flags $flags): set RedirectionGuard=no in setup.iss" }
  Write-Host 'ok - the installer runs without RedirectionGuard'
} finally {
  if ($wizard -and -not $wizard.HasExited) { $wizard.Kill() }
  if (-not $process.WaitForExit(10000)) { $process.Kill() }   # it removes the unpacked wizard by itself
}