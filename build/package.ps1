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
                if ($name -match '(^|/)(\.env(\..*)?|\.git|\.ssh|\.npmrc|settings\.json|server\.txt|Network\.exe|[^/]*-data|[^/]+\.(log|dpapi|pem|pfx|key|user))(/|$)') {
                    throw "Private configuration or test file in staging directory: $name"
                }
                if ($folder -eq 'RoomServer' -and $name -notmatch '^(Caddyfile|compose\.yaml|Dockerfile|\.dockerignore|README\.md|server/(index\.js|signaling\.js|package(-lock)?\.json|node_modules/ws/.+))$') {
                    throw "Unexpected RoomServer file: $name"
                }
                if ($folder -eq 'TogetherScroll' -and $name -notmatch '^(一起刷\.exe|使用说明\.txt|extension/(content\.js|douyin\.js|manifest\.json|popup\.(css|html|js)|README\.md|worker\.js)|server/(index\.js|signaling\.js|public-signal\.js|direct\.js|relay\.js|peer\.js|node\.(exe|LICENSE)|package(-lock)?\.json|node_modules/ws/.+)|rtc/(werift\.LICENSE|package(-lock)?\.json|node_modules/.+))$') {
                    throw "Unexpected desktop file: $name"
                }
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
$checksums=Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Name -in 'TogetherScroll-Setup.exe','TogetherScroll-Windows-x64.zip','RoomServer.zip' } | ForEach-Object {
    (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash + '  ' + $_.Name
}
[IO.File]::WriteAllText("$dir\SHA256SUMS.txt",($checksums -join "`n")+"`n",[Text.Encoding]::ASCII)
Get-ChildItem -LiteralPath $dir -File | Select-Object Name,Length
