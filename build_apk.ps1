$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$tc = Join-Path $root '.toolchain'
$assetsWww = Join-Path $root 'android\app\src\main\assets\www'

if (Test-Path $assetsWww) { Remove-Item $assetsWww -Recurse -Force }
New-Item -ItemType Directory -Force -Path $assetsWww | Out-Null
Copy-Item "$root\www\*" $assetsWww -Recurse -Force

if (Test-Path $tc) {
    $env:JAVA_HOME = "$tc\jdk"
    $env:ANDROID_HOME = "$tc\android-sdk"
    $env:PATH = "$tc\jdk\bin;$tc\gradle\bin;$tc\android-sdk\cmdline-tools\latest\bin;$env:PATH"
}

Push-Location "$root\android"
try {
    & gradle assembleRelease --no-daemon
} finally {
    Pop-Location
}

$apkSrc = "$root\android\app\build\outputs\apk\release\app-release.apk"
if (-not (Test-Path $apkSrc)) {
    throw "Release APK build failed: $apkSrc not found"
}
New-Item -ItemType Directory -Force -Path "$root\dist" | Out-Null
$apkDst = "$root\dist\MaiMemo-CET4-Reader.apk"
Copy-Item $apkSrc $apkDst -Force
Get-Item $apkDst | Select-Object FullName, Length
