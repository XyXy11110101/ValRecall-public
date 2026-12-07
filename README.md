# <img src="public/icons/icon48.png" width="40" height="40" alt="" /> ValRecall

[使用待办](docs/TASKS.zh-CN.md)讲解如何添加和勾选一项任务、只跳过今天、调整同一天的顺序，以及手机离线改动何时会出现在电脑。

公开版 v0.2.1 可在「整理待办」中使用上移、下移和移到顶部。列表内直接长按拖动属于后续版本。

看视频时按一个快捷键，把这一刻记下来。写一个问题，到时间再来回答。

Windows App 可独立管理待办、复习、伙伴和手机同步。Edge 或 Chrome 的采集侧栏支持 B 站、YouTube 和抖音的视频页，记录时间、画面和可读取的字幕，再由 FSRS 安排复习。资料保存在本机。安装和迁移步骤见 [Windows App 使用说明](docs/WINDOWS_APP.zh-CN.md)。

## 选择安装包

在 [GitHub Releases](https://github.com/XyXy11110101/ValRecall-public/releases/latest) 下载对应的 ZIP。

| 使用方式                                       | 下载文件                           | 打开位置                                                                                                     |
| ---------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Windows 电脑管理待办、复习和提醒，浏览器只采集 | `ValRecall-Windows-x64-public.zip` | 解压后双击 `ValRecall/ValRecall.exe`，浏览器采集与旧数据迁移见 [Windows 使用说明](docs/WINDOWS_APP.zh-CN.md) |
| 继续在 Edge 里使用完整功能                     | `ValRecall-0.2.1.zip`              | 解压后在 Edge 加载含有 `manifest.json` 的文件夹                                                              |

已经在用完整扩展的用户，请先导出备份。迁往桌面时，两种扩展共用同一公开版身份。先在原扩展导出迁移包，等桌面资料核对无误，再切换采集扩展。

### 完整扩展的安装

你不需要会编程。这个扩展没有上架应用商店，所以要用 Edge 的“开发人员模式”来加载。

1. 打开 [Releases 页面](https://github.com/XyXy11110101/ValRecall-public/releases)，下载 `ValRecall-版本号.zip`。
2. 把它解压到一个不会被删的文件夹，比如“文档”里的 `ValRecall`。解压后，这个文件夹里应该直接能看到 `manifest.json`。
3. 在 Edge 地址栏输入 `edge://extensions`，按回车。
4. 打开页面上的“开发人员模式”开关。
5. 点“加载解压缩的扩展”，选第 2 步的文件夹。

装好后会自动打开 ValRecall 首页，按上面的三步卡片开始就行。

**这个文件夹要一直留着。** Edge 每次都从这里读取扩展，删掉它扩展就不能用了。

Edge 有时会提示“关闭开发人员模式下的扩展”或“关闭开发人员模式?”。不要选择关闭，否则 ValRecall 就不能用了。如果有“2 周后提醒”，可以选它。

### 更新完整扩展

1. 先在 ValRecall 里导出一份备份（见下面的“备份”）。
2. 下载新版 zip，解压。
3. 用新版的文件替换原文件夹里的全部内容。不要在 `edge://extensions` 里点“删除”。
4. 回到 `edge://extensions`，点 ValRecall 上的“重新加载”按钮。

你的数据不在这个文件夹里，替换文件不会丢数据。

## 怎么用

1. 打开一个 B 站、YouTube 或抖音视频。
2. 看到想记住的地方，按 **Alt+Shift+M**。
3. 在侧边栏写一个问题和答案，保存。
4. 到时间后，打开 ValRecall 首页复习。先想答案，再看答案，然后给自己打分。

快捷键按了没反应，或者和别的软件冲突，就到 `edge://extensions/shortcuts` 改一个。

首页的待办可以点“开始”，把一件放进“工作中”卡片。卡片里可以写明计划：开始和结束时间、交付物和完成标准，比如“看完第九章，并写下三条笔记”，而不是只写“学习中”。计划只存在这台电脑上，不会同步到手机。

生日提醒默认关闭，在“设置”的“提醒”里打开。可以添加生日，每个生日可以写一段祝福语。每天在设定的时间（默认 09:00）提醒当天、1 天后和 7 天后的生日；勾了“卡点提醒”的生日，前一晚 23:55 再提醒一次。“复制祝福语”点一下就能复制，ValRecall 不会替你发消息。桌面版在 App 打开或留在托盘时提醒；完整扩展需要 Edge 运行。自己构建的手机版也能提醒，App 关着也会提醒，见 [docs/ANDROID.md](docs/ANDROID.md)。生日只存在你自己的电脑和配对的手机上。

网站改版后，字幕、作者这些信息可能读不到。缺这些信息时仍然可以保存。

## 伙伴和界面

- 默认伙伴是一只小熊。在「设置 → 我的伙伴」中可换上自己的图片，设置名字和台词，也可以隐藏伙伴。
- 没有 MiSans 字体。它的授权不允许单独分发，这里用霞鹜文楷和思源黑体。
- 这个版本和作者自用的版本不同。这个仓库由作者的个人版本导出，所以代码里能看到 `__VALRECALL_PUBLIC_RELEASE__` 这样的开关。
- 界面是中文的，没有英文版。少数文字还是英文。每次复习的评分按钮都是英文（Again、Hard、Good、Easy），复习总结里也用这些名称。部分错误提示和“技术提取详情”也是英文。

零花钱奖励默认隐藏。这个开关只管显示。关着时，账本照常记录，这些记录也会进入导出文件和手机同步。它只是自我奖励的记录，不是真钱。

## 手机和局域网同步

Windows 桌面包已经包含同步助手。Android 提供源码和构建说明；使用完整扩展时，也可按同步说明单独构建助手。

- 手机版：见 [docs/ANDROID.md](docs/ANDROID.md)。
- 手机和电脑在同一个 Wi-Fi 下同步待办和生日：见 [docs/LOCAL_SYNC.md](docs/LOCAL_SYNC.md)。

## 你的数据

- 桌面版的学习内容、截图和复习记录存在电脑的 App 资料库。完整扩展把这些内容保存在当前浏览器用户资料里。
- 生日通知会显示名字。生日只在你自己的电脑和配对的手机之间同步。
- 没有账号，没有云同步，没有统计，没有广告。
- 只有你主动捕获时，才会读取当前页面。

详细说明见 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 备份

**卸载完整扩展会删除它的浏览器资料库。** 桌面 App 拥有自己的资料库。换电脑或重装前，请从实际使用的版本导出备份。

建议每周导出一次。在 ValRecall 打开“设置”，进“备份与恢复”，点“导出全部数据”，把文件存到安全的地方。导出后，请确认文件已经存好。这个文件含有你的全部学习内容，不要发给别人。

移动扩展文件夹不会丢数据：在新位置重新加载就行，不要先卸载。

## 从源码构建

需要 Node.js，版本是 `^20.19`、`^22.13` 或 `24` 以上。作者用 Node 22 跑持续集成。

```powershell
npm ci
npm run build
```

如果提示 `running scripts is disabled`（禁止运行脚本），先在同一个窗口运行下面这行。它只对这个窗口有效，关掉窗口就失效：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
```

结果在 `dist` 文件夹，可以直接在 Edge 里加载。打成 zip：

```powershell
node scripts/package-release.mjs
```

zip 在 `build/release`。常用检查命令：`npm run typecheck`、`npm run lint`、`npm run test:run`、`npm run format:check`。

结构说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 许可证

代码用 [MIT 许可证](LICENSE)。用到的第三方代码和字体见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## English summary

ValRecall is a local-first Windows app for study, spaced repetition, tasks and birthday reminders. The desktop package includes a capture extension for Edge or Chrome, a focus window and a customizable companion. The full Edge extension is also available for users who keep their library in the browser.

Download the Windows x64 package or the full extension from [Releases](https://github.com/XyXy11110101/ValRecall-public/releases/latest). Existing users should back up their library before migration. Optional Android sync works on a paired local network. The Android client is distributed as source. The interface is in Chinese.
