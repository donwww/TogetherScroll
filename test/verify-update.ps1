param([switch]$Online)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$fx="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$fx\csc.exe" /nologo /main:UpdateTest /platform:x64 /codepage:65001 /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:Microsoft.CSharp.dll /r:System.Net.Http.dll /resource:client\UpdateKey.xml,publisher.xml /out:build\UpdateTest.exe build\Setup.cs client\Updates.cs test\Update.cs
if($LASTEXITCODE) { throw 'Could not compile update tests' }
if($Online) { & .\build\UpdateTest.exe --online } else { & .\build\UpdateTest.exe }
if($LASTEXITCODE) { throw 'Update tests failed' }
