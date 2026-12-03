[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$PackageDirectory,
      [ValidatePattern('^[a-p]{32}$')][string[]]$BrowserExtensionId=@())
$ErrorActionPreference='Stop'
$package=(Resolve-Path -LiteralPath $PackageDirectory).Path
$exe=Join-Path $package 'ValRecall.exe'
if(!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $package 'web/dashboard.html'))){throw '请选择已构建的 ValRecall 目录。'}
$runtime=@("${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application","$env:LOCALAPPDATA\Microsoft\EdgeWebView\Application") | Where-Object {Test-Path -LiteralPath $_}
if(!$runtime){throw '请先安装 Microsoft Evergreen WebView2 Runtime（支持离线安装包），然后再运行本脚本。'}
$shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'ValRecall.lnk'))
$shortcut.TargetPath=$exe
$shortcut.IconLocation=(Join-Path $package 'ValRecall.ico')+',0'
$shortcut.WorkingDirectory=$package
$shortcut.Save()
if($BrowserExtensionId.Count){
 $manifestPath=Join-Path $package 'com.valrecall.capture.json'
 $manifest=@{name='com.valrecall.capture';description='ValRecall local capture inbox';path=$exe;type='stdio';allowed_origins=@($BrowserExtensionId|Sort-Object -Unique|ForEach-Object {"chrome-extension://$_/"})}
 [IO.File]::WriteAllText($manifestPath,($manifest|ConvertTo-Json))
 foreach($browser in @('Google\Chrome','Microsoft\Edge')){
   $key=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\$browser\NativeMessagingHosts\com.valrecall.capture")
   try{$key.SetValue('',$manifestPath)}finally{$key.Dispose()}
 }
}
Write-Output "已创建开始菜单快捷方式。请保留 $package 。"
