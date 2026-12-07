# 结构说明

待办的创建、排序、按日期完成、奖励及同步边界见[待办使用指南](TASKS.zh-CN.md)。核对实现时，从任务模型、整理待办界面、数据库完成记录及手机同步测试追踪同一个例子。

Windows App 在本机 WebView2 中运行共用看板，用 WinForms 提供托盘、专注小窗和提醒。Edge 或 Chrome 的 Manifest V3 侧栏把用户确认的采集写入本机暂存，桌面保存并确认后才清理。用户头像仅通过配对的局域网连接传到手机。操作步骤见 [Windows App 使用说明](WINDOWS_APP.zh-CN.md)。

## 入口

| 文件                               | 作用                                  |
| ---------------------------------- | ------------------------------------- |
| `src/background/index.ts`          | Service worker：捕获流程、截图、提醒  |
| `src/content/index.ts`             | 内容脚本：收到捕获消息后才读取视频页  |
| `sidepanel.html`、`src/sidepanel/` | 侧边栏：写问题、保存                  |
| `dashboard.html`、`src/dashboard/` | 首页：复习、资料库、待办、设置        |
| `mobile.html`、`src/mobile/`       | 手机 App 里的网页界面                 |
| `native/android/`                  | 手机 App 外壳和局域网客户端（Kotlin） |
| `native/windows/`                  | Windows 同步助手（C#）                |

## 主要模块

| 目录              | 作用                                                       |
| ----------------- | ---------------------------------------------------------- |
| `src/adapters/`   | 各网站的页面读取。网站相关的选择器大多在这里               |
| `src/database/`   | IndexedDB 仓库层、迁移和备份。只有这里访问数据库           |
| `src/fsrs/`       | `FsrsService`，封装 `ts-fsrs`。界面不直接计算复习时间      |
| `src/generators/` | `LearningItemGenerator`，按规则生成条目，不用 AI           |
| `src/models/`     | 数据模型和带版本的消息协议                                 |
| `src/reminders/`  | 提醒、每日计划和生日提醒                                   |
| `src/sync/`       | 和同步助手通信，同步待办、奖励记录和生日                   |
| `src/edition/`    | 只属于这个公开版的代码：首次引导、数据安全提示、奖励开关等 |

B 站字幕的选择器不只在 `src/adapters/`。`src/background/page-subtitle-bridge.ts` 也写了一份，因为它要在页面环境里单独运行。B 站改版时，两处都要查。

跨边界的数据（消息、存储、导入文件）先当作 `unknown`，通过运行时检查后才使用。读取可选信息失败只算警告，不会挡住保存。

## 生日提醒

生日功能默认关闭。开关存在数据库里，和手机同步。

- 规则：`src/models/birthday.ts` 管生日记录、删除标记和下一次生日的计算；`birthday-replica.ts` 按最近一次修改合并两边的数据；`birthday-reminders.ts` 决定什么时候提醒、通知写什么。它们都是纯函数，不碰浏览器和存储。
- 测试向量：`src/models/birthday-vectors.json`。TypeScript 测试和 Android 的 `BirthdayRulesTest` 都重放它，所以 Kotlin 版的 `BirthdayRules.kt` 必须和 TypeScript 规则给出相同结果。改规则时两边一起改，再运行 `.\scripts\build-android.ps1 -Configuration Test`。
- 电脑：IndexedDB 的 `birthdays` 仓库，由 `src/database/birthdays.ts` 读写，备份文件也带生日。`src/reminders/birthday-reminder-service.ts` 用三个 alarm：`valrecall.birthday`（每天的提醒时间）、`valrecall.birthday-wish`（卡点提醒）和 `valrecall.birthday-retry`（失败后只重试一次）。
- 同步：电脑用能力标志 `birthdays: 1` 表示支持生日。手机先用 `type: 'birthdays'` 请求分批发出待同步的生日，再在拉取时带上 `birthdays: 1`，拿回电脑上的全部生日。有一边不支持时，照旧只同步待办和奖励记录。
- 手机网页：`src/database/mobile-birthdays.ts` 存生日，页面在 `src/mobile/`。网页用桥请求 `birthdays.publish` 把提醒要用的名字、月日和设置交给 Android，不含祝福语、备注和出生年份。桥还有 `notifications.status`、`notifications.request`、`notifications.test`、`notifications.settings` 和 `clipboard.write`。
- Android：`BirthdayPolicy.kt` 检查收到的规则，`BirthdayStore.kt` 把它存在 App 内部，`BirthdayScheduler.kt` 和 `BirthdayReceiver.kt` 用 AlarmManager 定时，`BirthdayNotifier.kt` 发通知。`BirthdayReceiver` 接收开机和改时间的广播，默认停用，打开生日功能后才启用。新增的权限见 `docs/PRIVACY.md`。

系统明确报错时，电脑和手机先发完同一批其他人的卡点通知，再等 250 毫秒。两端重新检查通知权限、开关和生日日期，只对仍应发送的失败通知补试一次。

## 版本开关

`edition.json` 决定构建版本，构建时变成常量 `__VALRECALL_PUBLIC_RELEASE__`（见 `vite.edition.ts`）。这个仓库由作者的个人版本导出，开关在这里是 `true`。`src/edition/` 里的组件通过动态加载引入。内容脚本的构建没有这个常量，所以内容脚本不能使用它。

## 依赖

依赖越少越好。运行时只有四个直接依赖：

| 依赖                 | 为什么需要                        |
| -------------------- | --------------------------------- |
| `react`、`react-dom` | 界面                              |
| `ts-fsrs`            | FSRS 复习算法的官方实现，不自己写 |
| `qrcode-generator`   | 显示手机配对二维码，不需要联网    |

开发工具有 Vite、TypeScript、Vitest、ESLint、Prettier。`fake-indexeddb` 和 `jsdom` 只用于测试。IndexedDB、消息和截图都直接用浏览器 API。

## 构建和发布

- `npm run build`：输出到 `dist`。
- `npm run build:mobile`：输出到 `build/mobile-web`，给手机 App 用。
- `node scripts/package-release.mjs`：把 `dist` 打成 `build/release/ValRecall-版本号.zip`，并加入许可证文件。如果发现角色图片、MiSans 字体文件或 `.map` 文件，会拒绝打包。

公开版的 `manifest.json` 里有固定的 `key`，所以扩展 ID 不随文件夹变化。这个 `key` 只是公钥，仓库里没有对应的私钥。

隐私相关的设计见 `docs/PRIVACY.md`。
