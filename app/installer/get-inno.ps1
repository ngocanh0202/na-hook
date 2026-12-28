# Install the Inno Setup that the installer is made with, for the current user. For CI; at home winget does the same.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$file = Join-Path ([IO.Path]::GetTempPath()) 'innosetup-6.7.3.exe'
Invoke-WebRequest 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_3/innosetup-6.7.3.exe' -OutFile $file
if ((Get-FileHash $file -Algorithm SHA256).Hash -ne '9c73c3bae7ed48d44112a0f48e66742c00090bdb5bef71d9d3c056c66e97b732') { throw 'innosetup-6.7.3.exe has another SHA-256 than expected' }
$process = Start-Process $file '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CURRENTUSER' -PassThru -Wait
if ($process.ExitCode -ne 0) { throw "Inno Setup was not installed (exit $($process.ExitCode))" }
