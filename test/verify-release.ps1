# Run in a fresh PowerShell 7 process. No certificate is installed or trusted by Windows.
param([int]$IdleSeconds=0,[switch]$PublicSignaling)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
& .\build\compile.ps1 Network
$folder = Join-Path (Get-Location) ('build\verify-'+[guid]::NewGuid().ToString('N').Substring(0,8))
$app = Join-Path $folder 'TogetherScroll'
$install=Start-Process -FilePath '.\dist\TogetherScroll-Setup.exe' -ArgumentList '--extract',('"' + $folder + '"') -WindowStyle Hidden -Wait -PassThru
if($install.ExitCode -ne 0) { throw 'Failed to extract installation package.' }
foreach ($item in Get-ChildItem -LiteralPath 'dist\TogetherScroll' -File -Recurse -Force) {
    $relative=$item.FullName.Substring((Resolve-Path -LiteralPath 'dist\TogetherScroll').Path.Length+1)
    $check=Join-Path $app $relative
    if((Get-FileHash -LiteralPath $check).Hash -ne (Get-FileHash -LiteralPath $item.FullName).Hash){throw "Mismatch: $relative"}
}
Write-Output "All extracted files matched $app"
Copy-Item -LiteralPath 'build\Network.exe' -Destination $app
$env:YQS_RTC_LOOPBACK='1'
$env:YQS_STUN='off'
$env:TEST_INVITE_IDLE='0'
$env:TEST_URL='ws://127.0.0.1:8765'
& "$app\Network.exe"
if ($LASTEXITCODE) {throw 'Failed local integration test'}
$env:TEST_URL='peer'
$env:TEST_SIGNAL=''
& "$app\Network.exe"
if ($LASTEXITCODE) {throw 'Failed offline P2P integration test'}
$rsa=[Security.Cryptography.RSA]::Create(2048)
$request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
$san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$san.AddIpAddress([Net.IPAddress]::Loopback)
$request.CertificateExtensions.Add($san.Build())
$cert=$request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddHours(1))
$keyFile=Join-Path $folder 'temp-key.pem'
$certFile=Join-Path $folder 'temp-cert.pem'
[IO.File]::WriteAllText($keyFile,$rsa.ExportPkcs8PrivateKeyPem())
[IO.File]::WriteAllText($certFile,$cert.ExportCertificatePem())
$rsa.Dispose()
$cert.Dispose()
$start=[Diagnostics.ProcessStartInfo]::new('node.exe')
$start.UseShellExecute=$false
$start.CreateNoWindow=$true
$start.RedirectStandardInput=$true
$start.RedirectStandardOutput=$true
$start.ArgumentList.Add('test/tls-server.cjs')
$start.ArgumentList.Add($keyFile)
$start.ArgumentList.Add($certFile)
$proxy=[Diagnostics.Process]::Start($start)
try {
    $port=$proxy.StandardOutput.ReadLine()
    if ($port -notmatch '^\d+$') {throw 'Local TLS proxy failed'}
    $env:NODE_EXTRA_CA_CERTS=$certFile
    $env:TEST_SIGNAL="wss://127.0.0.1:$port"
    $env:TEST_INVITE_IDLE="$IdleSeconds"
    & "$app\Network.exe"
    if ($LASTEXITCODE) {throw 'Failed TLS signaling integration test'}
    $env:YQS_TEST_NO_UDP='1'
    $env:TEST_INVITE_IDLE='0'
    & "$app\Network.exe"
    if ($LASTEXITCODE) {throw 'Failed encrypted WSS relay integration test'}
} finally {
    $env:YQS_TEST_NO_UDP=$null
    $proxy.StandardInput.Close()
    if(!$proxy.WaitForExit(1500)) { $proxy.Kill() }
    $proxy.Dispose()
    [IO.File]::Delete($keyFile)
    [IO.File]::Delete($certFile)
}
if ($PublicSignaling) {
    $env:NODE_EXTRA_CA_CERTS=$null
    $env:TEST_SIGNAL='peerjs'
    $env:TEST_INVITE_IDLE='0'
    & "$app\Network.exe"
    if ($LASTEXITCODE) {throw 'Failed public signaling test'}
}
