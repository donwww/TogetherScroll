$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
& "$PSScriptRoot\compile.ps1" App
$dist=Join-Path (Get-Location) "dist"
$root=Join-Path $dist "TogetherScroll"
$srv=Join-Path $root "server"
$edge=Join-Path $root "extension"
$rtc=Join-Path $root "rtc"
$docker=Join-Path $dist "RoomServer"
New-Item -ItemType Directory -Force -Path $root,$srv,$edge,$rtc,"$srv\node_modules",$docker,"$docker\server\node_modules" | Out-Null
Copy-Item -LiteralPath 'build\Together.exe' -Destination "$root\一起刷.exe" -Force
Copy-Item -LiteralPath 'server\index.js','server\peer.js','server\direct.js','server\relay.js','server\signaling.js','server\public-signal.js','server\package.json','server\package-lock.json' -Destination $srv -Force
Copy-Item -LiteralPath 'rtc\package.json','rtc\package-lock.json' -Destination $rtc -Force
Copy-Item -LiteralPath 'server\node_modules\ws' -Destination "$srv\node_modules" -Recurse -Force
Copy-Item -LiteralPath 'rtc\node_modules' -Destination $rtc -Recurse -Force
Copy-Item -LiteralPath 'build\werift.LICENSE' -Destination $rtc -Force
$runtime=(Get-Command node.exe).Source
if ((& $runtime --version) -ne 'v22.19.0') {throw 'Update the matching Node.js LICENSE before distributing another version.'}
Copy-Item -LiteralPath $runtime -Destination "$srv\node.exe" -Force
Copy-Item -LiteralPath 'build\node.LICENSE' -Destination $srv -Force
Copy-Item -LiteralPath 'extension\content.js','extension\douyin.js','extension\manifest.json','extension\popup.css','extension\popup.html','extension\popup.js','extension\README.md','extension\worker.js' -Destination $edge -Force
if(Test-Path -LiteralPath '使用说明.md') { Copy-Item -LiteralPath '使用说明.md' -Destination "$root\使用说明.txt" -Force }
Copy-Item -LiteralPath 'deploy\Caddyfile','deploy\compose.yaml','deploy\Dockerfile','deploy\.dockerignore','deploy\README.md' -Destination $docker -Force
Copy-Item -LiteralPath 'server\index.js','server\signaling.js','server\package.json','server\package-lock.json' -Destination "$docker\server" -Force
Copy-Item -LiteralPath 'server\node_modules\ws' -Destination "$docker\server\node_modules" -Recurse -Force
