#Requires -Version 7.0
param([switch]$Initialize)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$keyDir=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'TogetherScrollPublisher'
$private=Join-Path $keyDir 'release-v1.dpapi'
$public=Join-Path (Get-Location) 'client/UpdateKey.xml'
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$rsa=[Security.Cryptography.RSA]::Create(3072)
try {
    if ($Initialize) {
        if ((Test-Path $public) -or (Test-Path $private)) { throw 'Existing signing identity found. Refusing to replace it.' }
        [IO.Directory]::CreateDirectory($keyDir) | Out-Null
        $protected=[Security.Cryptography.ProtectedData]::Protect($rsa.ExportPkcs8PrivateKey(),$null,$scope)
        [IO.File]::WriteAllBytes($private,$protected)
        [IO.File]::WriteAllText($public,$rsa.ToXmlString($false))
        Write-Output 'Generated public key. Signing material is protected for the publishing Windows user.'
        return
    }
    $plain=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($private),$null,$scope)
    $read=0
    $rsa.ImportPkcs8PrivateKey($plain,[ref]$read)
    if ($rsa.ToXmlString($false) -cne [IO.File]::ReadAllText($public).Trim()) {throw 'Publisher key mismatch.'}
    $setup=Get-Item 'dist/TogetherScroll-Setup.exe'
    $version=[Reflection.AssemblyName]::GetAssemblyName($setup.FullName).Version
    $app=Get-Item 'dist/TogetherScroll/一起刷.exe'
    if ($version -ne [Reflection.AssemblyName]::GetAssemblyName($app.FullName).Version -or $version.Revision -ne 0) {throw 'Version mismatch'}
    $hash=(Get-FileHash -LiteralPath $setup.FullName -Algorithm SHA256).Hash
    $payload="TogetherScroll|$($version.ToString(3))|$($setup.Length)|$hash"
    $signature=$rsa.SignData([Text.Encoding]::ASCII.GetBytes($payload),[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
    [IO.File]::WriteAllText((Join-Path $setup.DirectoryName 'update.txt'),$payload+'|'+[Convert]::ToBase64String($signature))
    Write-Output "Signed release $version"
} finally { $rsa.Dispose() }
