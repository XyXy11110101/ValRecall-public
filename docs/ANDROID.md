# 自己构建手机版

手机上点标题查看备注、点左侧圆圈完成；离线调整后何时在电脑看到，见[待办使用指南](TASKS.zh-CN.md)。

本仓库不提供手机安装包。想用手机版，要自己构建。需要 Android 8.0 或更新的手机。

这个手机版用来看、添加和完成待办，也可以记生日、按时提醒，不含学习内容。它要配合电脑上的同步助手使用，见 `docs/LOCAL_SYNC.md`。

## Windows：调试版（最简单）

先装好 Node.js，然后在仓库目录打开 PowerShell。如果提示 `running scripts is disabled`（禁止运行脚本），先在同一个窗口运行下面这行。它只对这个窗口有效，关掉窗口就失效：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
```

然后运行：

```powershell
npm ci
npm run build:mobile
.\scripts\build-android.ps1 -Bootstrap -Configuration Debug
```

`-Bootstrap` 会下载 JDK 17、Gradle 9.3.1 和 Android SDK 到 `%LOCALAPPDATA%\ValRecall\toolchains`，并核对校验值。以后再构建可以去掉它。

结果在 `build\android\ValRecall-debug.apk`。脚本不会自动安装到手机。把这个文件传到手机上安装即可，也可以用 SDK 里的 `adb install`。

## Windows：正式版

```powershell
npm ci
npm run build:mobile
.\scripts\build-android.ps1 -Bootstrap -Configuration Release
```

第一次运行时，脚本会在 `%LOCALAPPDATA%\ValRecall\android-signing` 为你创建自己的签名密钥。密钥文件是 `valrecall-release.p12`，它的密码加密存在 `password.dpapi`，只有当前 Windows 用户能解开。

结果在 `build\android\ValRecall-release.apk`。

**这把密钥要自己保管好。** 更新已安装的 App 必须用同一把密钥。丢了密钥，只能卸载 App 再重装，手机上的数据也会被删除。

不要加 `-RequireExistingSigningKey`。这个参数要求密钥已经存在，否则直接报错。

调试版和正式版的签名不同，不能互相覆盖安装。

## 其他系统

作者只在 Windows 上构建过，其他系统上的步骤没有实际试过。构建脚本只支持 Windows，所以要手动准备：

- JDK 17
- Android SDK：`platforms;android-37.0`
- Gradle 9.3.1（本仓库不带 Gradle wrapper）
- Node.js

然后在仓库目录运行：

```sh
npm ci
npm run build:mobile
export ANDROID_HOME=你的 SDK 路径
gradle -p native/android --no-daemon testDebugUnitTest assembleDebug
```

结果在 `native/android/app/build/outputs/apk/debug/app-debug.apk`。

构建正式版要自己用 `keytool` 创建密钥（别名用 `valrecall`），设置环境变量 `VALRECALL_ANDROID_KEYSTORE`、`VALRECALL_ANDROID_STORE_PASSWORD` 和 `VALRECALL_ANDROID_KEY_PASSWORD`，再运行 `gradle -p native/android --no-daemon assembleRelease`。

## 生日提醒

生日功能默认关闭。在 App 的“设置”里找到“生日”，打开“使用生日功能”。电脑上“设置”的“提醒”里也有同一个开关，两边会同步。

- 手机要先和电脑配对一次。之后不连电脑也能添加生日，App 关着、手机重启后也会提醒。
- 每天在设定的时间（默认 09:00）提醒当天、1 天后和 7 天后的生日。勾了“卡点提醒”的生日，前一晚 23:55 再提醒一次。
- 打开生日功能时，Android 13 及以上会询问能否发通知。拒绝后，设置里会显示“通知没开，收不到生日提醒。”，按旁边的按钮可以再开。
- Android 12 及以上，App 长期不打开可能被系统暂停，提醒也会停。设置里出现“长期不打开 App，系统会暂停生日提醒。”时，点“去系统设置关闭”。
- 从 Android 12 起，每天那次提醒可能晚到一小时以内。强制停止 App 后，要再打开一次 App 才会恢复提醒。
- 中号和大号桌面小组件会显示一行近期生日，最小的尺寸不显示。
- “复制祝福语”把祝福语写进剪贴板，要你自己发送。App 不会替你发消息。

## 权限和隐私

App 要用相机扫配对二维码，要用本地网络连接电脑。生日提醒还要用通知（`POST_NOTIFICATIONS`）、开机后重新设好提醒（`RECEIVE_BOOT_COMPLETED`）和准点闹钟（`USE_EXACT_ALARM`，Android 12 及以下是 `SCHEDULE_EXACT_ALARM`）。生日通知会显示名字。详情见 `docs/PRIVACY.md`。
