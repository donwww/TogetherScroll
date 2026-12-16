param([ValidateSet('App','Network','Preview','Adapters')][string]$Mode='App')
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$fx="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$refs=@('/r:System.Web.Extensions.dll','/r:System.Security.dll','/r:System.Xaml.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll',"/r:$fx\WPF\WindowsBase.dll","/r:$fx\WPF\PresentationCore.dll","/r:$fx\WPF\PresentationFramework.dll")
$files=@('client\Hub.cs','client\Peer.cs','client\Diagnostics.cs','client\PeerAdapters.cs')
$options=@('/nologo','/codepage:65001','/optimize+','/platform:x64')
if ($Mode -in 'App','Preview') {
    $refs+=@('/r:System.Net.Http.dll','/resource:client\UpdateKey.xml,publisher.xml')
    $files+='client\Updates.cs'
    $files+=@(Get-ChildItem -Path client -Filter 'Shell*.cs' | ForEach-Object { $_.FullName })
}
if ($Mode -eq 'App') {
    & "$PSScriptRoot\icon.ps1"
    $files+='client\Program.cs'
    $options+=@('/target:winexe','/win32icon:build\app.ico','/win32manifest:client\app.manifest','/out:build\Together.exe')
} else {
    $files+="test\$Mode.cs"
    $options+=@('/target:exe',"/out:build\$Mode.exe")
}
& "$fx\csc.exe" @options @refs @files
if ($LASTEXITCODE -ne 0) {throw "Compilation failed for $Mode"}
