[CmdletBinding()]
param([string]$DotnetPath, [switch]$Private, [switch]$SmokeTest, [switch]$KeepExpanded, [string]$OutputDirectory)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
$oldOutput=$env:VALRECALL_BUILD_OUT_DIR
$stage=$null
try {
    if (!$DotnetPath) {
        $locations=@("$env:LOCALAPPDATA\ValRecall\Toolchains")
        $DotnetPath=$locations | ForEach-Object {Join-Path $_ 'dotnet-10.0.401\dotnet.exe'} | Where-Object {Test-Path $_} | Select-Object -First 1
        if (!$DotnetPath) {$DotnetPath='dotnet'}
    }
    $publicSource=(Get-Content -LiteralPath (Join-Path $root 'edition.json') -Raw|ConvertFrom-Json).publicRelease
    if ($publicSource -eq [bool]$Private){throw 'Select the matching edition. Build the public package from the exported public source.'}
    $edition=if($Private){'private'}else{'public'}
    $buildRoot=Join-Path $root 'build'
    $out=if ($OutputDirectory) {$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)} else {Join-Path $buildRoot "desktop-app\$edition"}
    if (!$out.StartsWith($buildRoot+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Output must be a subdirectory of build.'}
    $runId=[Guid]::NewGuid().ToString('N')
    $stage=Join-Path $out "stage-$runId"
    New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
    $env:VALRECALL_BUILD_OUT_DIR=Join-Path $stage 'web-stage'
    $build=if($Private){'build:private'}else{'build'}
    & npm.cmd run $build
    if($LASTEXITCODE){throw 'Web build failed'}
    $candidate=Join-Path $stage 'package'
    $app=Join-Path $candidate 'ValRecall'
    $version=(Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw|ConvertFrom-Json).version
    $publishArgs=@('-c','Release','-r','win-x64','--self-contained','true',"-p:Version=$version",'-p:DebugType=None','-p:DebugSymbols=false')
    & $DotnetPath publish native/desktop/ValRecall.Desktop.csproj @publishArgs -o $app
    if($LASTEXITCODE){throw 'Desktop build failed'}
    & $DotnetPath publish native/windows/ValRecall.SyncHost.csproj @publishArgs -o (Join-Path $app 'helper')
    if($LASTEXITCODE){throw 'Sync helper build failed'}
    $web=Join-Path $app 'web'
    New-Item -ItemType Directory -Path $web -Force | Out-Null
    foreach ($entry in @('dashboard.html','assets','fonts','icons')) {
        Copy-Item -LiteralPath (Join-Path $env:VALRECALL_BUILD_OUT_DIR $entry) -Destination $web -Recurse
    }
    $page=Join-Path $web 'dashboard.html'
    $policy="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; object-src 'none'; frame-src 'none'; base-uri 'none'"
    [IO.File]::WriteAllText($page,([IO.File]::ReadAllText($page).Replace('<head>',('<head><meta http-equiv="Content-Security-Policy" content="'+$policy+'">'))))
    [IO.File]::WriteAllText((Join-Path $app 'edition.txt'),$edition)
    $capture=Join-Path $candidate 'capture-extension'
    New-Item -ItemType Directory -Path $capture -Force | Out-Null
    Copy-Item -Path "$env:VALRECALL_BUILD_OUT_DIR\*" -Destination $capture -Recurse -Force
    $manifestPath=Join-Path $capture 'manifest.json'
    $manifest=Get-Content -Raw -LiteralPath $manifestPath|ConvertFrom-Json
    $manifest|Add-Member -Force -NotePropertyName version_name -NotePropertyValue 'ValRecall Capture'
    $manifest.permissions=@($manifest.permissions)+@('nativeMessaging')|Sort-Object -Unique
    $manifest.optional_permissions=@($manifest.optional_permissions|Where-Object {$_ -ne 'nativeMessaging'})
    [IO.File]::WriteAllText($manifestPath,($manifest|ConvertTo-Json -Depth 20))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install-desktop.ps1') -Destination $candidate
    Copy-Item -LiteralPath (Join-Path $root 'docs/WINDOWS_APP.zh-CN.md') -Destination $candidate
    if ($publicSource) {
        foreach($name in 'LICENSE','THIRD_PARTY_NOTICES.md') {
            Copy-Item -LiteralPath (Join-Path $root $name) -Destination $candidate
        }
        # Resolve notices for the exact SDK and runtime versions in the published binaries.
        $folders=(Get-Content -LiteralPath 'native/desktop/obj/project.assets.json' -Raw|ConvertFrom-Json).packageFolders.psobject.Properties.Name
        $components=foreach($deps in @("$app/ValRecall.deps.json","$app/helper/ValRecall.SyncHost.deps.json")) {
            (Get-Content -LiteralPath $deps -Raw|ConvertFrom-Json).libraries.psobject.Properties.Name |
                Where-Object {$_ -like 'runtimepack.*' -or $_ -like 'Microsoft.Web.WebView2/*'} |
                ForEach-Object {$_ -replace '^runtimepack\.',''}
        }
        foreach($component in ($components|Sort-Object -Unique)) {
            $source=$folders | ForEach-Object {Join-Path $_ $component} | Where-Object {Test-Path -LiteralPath $_ -PathType Container} | Select-Object -First 1
            if (!$source) {throw "Missing package for notices: $component"}
            $notices=@(Get-ChildItem -LiteralPath $source -File | Where-Object {$_.Name -match '^(LICENSE|NOTICE|THIRD-PARTY-NOTICES)(\.txt)?$'})
            if (!($notices | Where-Object {$_.Name -like 'LICENSE*'})) {throw "Missing license: $component"}
            $dest=New-Item -ItemType Directory -Force -Path (Join-Path "$candidate/licenses" $component)
            foreach($notice in $notices){Copy-Item -LiteralPath $notice.FullName -Destination $dest.FullName}
        }
    }
    if($SmokeTest){
        $p=Start-Process -WindowStyle Hidden -FilePath (Join-Path $app 'ValRecall.exe') -ArgumentList '--smoke-test' -PassThru
        if(!$p.WaitForExit(60000)){ $p.Kill();throw 'Smoke test timed out'}
        if($p.ExitCode){
            $failure=Get-ChildItem -LiteralPath (Join-Path $stage 'smoke-profiles') -Recurse -Filter 'failure.txt' -File | Select-Object -First 1
            if($failure){throw ("Desktop smoke test failed: "+[IO.File]::ReadAllText($failure.FullName))}
            throw 'Desktop smoke test failed'
        }
    }
    $zip=Join-Path $out "ValRecall-Windows-x64-$edition.zip"
    $stagedZip=Join-Path $stage 'package.zip'
    Compress-Archive -Path (Join-Path $candidate '*') -DestinationPath $stagedZip -CompressionLevel Fastest
    if ([IO.File]::Exists($zip)) {[IO.File]::Replace($stagedZip,$zip,[System.Management.Automation.Language.NullString]::Value)} else {[IO.File]::Move($stagedZip,$zip)}
    Write-Output "Built $zip"
    if ($KeepExpanded) {
        $expanded=Join-Path $out "package-$runId"
        Move-Item -LiteralPath $candidate -Destination $expanded
        Write-Output "Expanded executable: $expanded\ValRecall\ValRecall.exe"
    }
} finally {
    $env:VALRECALL_BUILD_OUT_DIR=$oldOutput
    Pop-Location
    if ($stage -and (Test-Path -LiteralPath $stage)) {
        $actual=(Resolve-Path -LiteralPath $stage).Path
        if ($actual -ne (Join-Path $out "stage-$runId") -or !$actual.StartsWith($buildRoot+'\',[StringComparison]::OrdinalIgnoreCase)) {throw 'Unexpected staging directory'}
        # WebView2 can keep its smoke profile open briefly after the app exits.
        for ($attempt=1; $attempt -le 5; $attempt++) {
            try {
                Remove-Item -LiteralPath $actual -Recurse -Force -ErrorAction Stop
                break
            } catch {
                if ($attempt -eq 5) {Write-Warning "Could not clear build staging at $actual"; break}
                Start-Sleep -Seconds 1
            }
        }
    }
}
