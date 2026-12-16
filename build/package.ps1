$ErrorActionPreference='Stop'
& "$PSScriptRoot\stage.ps1"
$dir=Join-Path (Get-Location) 'dist'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function Write-ReleaseArchive([string]$folder,[string]$file) {
    $src=Join-Path $dir $folder
    $dest=Join-Path $dir $file
    $stream=[IO.File]::Create($dest)
    try {
        $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true,[Text.Encoding]::UTF8)
        try {
            foreach ($item in Get-ChildItem -LiteralPath $src -Recurse -File -Force) {
                $name=$item.FullName.Substring($src.Length+1).Replace('\','/')
                if ($name -match '^test-data/|^Network.exe$') {throw 'Test artifacts in release.'}
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$item.FullName,$name,[IO.Compression.CompressionLevel]::Fastest) | Out-Null
            }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
}
Write-ReleaseArchive 'TogetherScroll' 'TogetherScroll-Windows-x64.zip'
Write-ReleaseArchive 'RoomServer' 'RoomServer.zip'
$fx="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
& "$fx\csc.exe" /nologo /target:winexe /optimize+ /platform:x64 /codepage:65001 /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:Microsoft.CSharp.dll /win32icon:build\app.ico /win32manifest:client\app.manifest /resource:dist\TogetherScroll-Windows-x64.zip,portable.zip /out:dist\TogetherScroll-Setup.exe build\Setup.cs
if ($LASTEXITCODE -ne 0) {throw 'Setup compilation failed.'}
Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -in 'TogetherScroll-Setup.exe','TogetherScroll-Windows-x64.zip','RoomServer.zip' } | ForEach-Object {
    (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash + '  ' + $_.Name
} | Set-Content -LiteralPath "$dir\SHA256SUMS.txt" -Encoding ascii
Get-ChildItem -LiteralPath $dir -File | Select-Object Name,Length
