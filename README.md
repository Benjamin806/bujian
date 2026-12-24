# 步间 · Bujian

我经常边走边办公，一忙起来就忘了时间。于是写了「步间」，在 Mac 菜单栏就能控制 WalkingPad A1，也能提醒自己坐下、休息、喝水。

**走 30 分钟 → 休息 5 分钟 → 坐着专注 25 分钟 → 休息。** 下一轮走步要自己点开始。临时走开，停稳后可以保留进度，回来点「继续走步」。也能单独用走步或坐姿模式。

![步间的走步办公界面，使用模拟数据](docs/preview.png)

[使用指南](docs/guide.md) · [下载源码](https://github.com/Benjamin806/bujian/archive/refs/heads/main.zip) · [反馈问题](https://github.com/Benjamin806/bujian/issues)

## 适合谁

- 用 Mac，家里有 WalkingPad A1，设备型号为 `ksmb.walkingpad.v1`。目前只验证过米家中国大陆区、账号下仅一台匹配走步机的情况。其他型号或蓝牙版未验证。
- Mac 与走步机在同一局域网，设备已绑定米家。首次配对需要联网扫码，此后日常控制走局域网。
- 目前提供源码，需要在 Mac 上编译。个人项目，与小米、WalkingPad 无隶属关系。

## 第一次使用

准备 macOS 14 或更新版本、Xcode 命令行工具、Node.js 24、pnpm 10 和 uv。缺少命令行工具可运行 `xcode-select --install`。如果已装 Homebrew 且缺少其余工具，可以运行 `brew install node@24 pnpm@10 uv`，按安装提示将它们加入 PATH。

在终端运行下面的命令。已下载 ZIP 的话，先解压，在项目文件夹打开终端，从第三行开始。

```sh
git clone https://github.com/Benjamin806/bujian.git
cd bujian
zsh install.sh
```

安装脚本准备 Python 3.12 环境、安装依赖、下载并校验扫码组件、编译本地应用。**安装不会登录账号或启动走步机。** 阅读下方的配对说明后再运行配对命令。

```sh
zsh 重新授权.command
```

用米家 App 扫码确认。配对后会自动只读检查型号、状态和速度。确认结果正确，再运行 `open 步间.app`。之后双击即可。请保留整个项目文件夹，应用需要旁边的运行环境。升级 Node 后如果打不开，重新运行安装脚本。

## 先了解设备控制

**请把原遥控器放在手边，确认走步带完全停稳再离开。** 软件通过网络发指令，不能充当紧急停止装置。断网、电脑休眠或退出应用都可能使定时停机失效，退出应用不会让走步带停下。

- 首次使用先停稳，用 `zsh 读取状态.command` 核对，再站稳后点开始。步间会切到 M 档，必要时将设备保存的启动速度改为 2.5 km/h。切到其他窗口不会取消已点击的启动。
- 看到「累计走满 30 分钟自动停机」才表示本轮已启用定时停止。显示「已走时长」时请自行停机。默认也会跟踪符合条件的遥控器起步，可在设置中关闭自动停机。
- 连续停稳 10 分钟会进入待机，临时暂停等你续走时除外。待机仍然通电。更新代码前先停稳并退出应用。

## 配对和隐私

扫码时，第三方连接器会访问小米云，读取账号下的家庭和设备列表。请只在自己的 Mac 上运行并核对登录请求。步间仅将选中走步机的 IP、型号和本地 Token 写入 macOS 钥匙串的 `WalkingPad A1 LAN` 项。脚本不保存云端会话。可在“钥匙串访问”中删除该项。设备换 IP 或重新绑定后需重新配对。

活动记录在 `~/Library/Application Support/步间/`，可导出 CSV。不要在 Issue 或提交中上传二维码、Token、原始日志、导出记录或账号截图。

## 想自己改

- 改专注、休息或喝水间隔，先看应用设置。想改默认值和流程，看 [rhythm.ts](rhythm.ts)。
- 改面板和菜单栏，看 [app/Office.swift](app/Office.swift) 和 [app/main.swift](app/main.swift)。
- 改设备控制，先读 [controls.ts](controls.ts)、[timer.ts](timer.ts) 和 [monitor.py](monitor.py)。速度和停机时间在多处有保护，别只改显示数字。
- [office.ts](office.ts) 连接界面、计时逻辑和设备进程。[steps.ts](steps.ts) 负责步数统计。

安装后可用以下命令验证修改。测试使用模拟数据，不需要扫码或连接实机。

```sh
pnpm test controls.test.ts rhythm.test.ts timer.test.ts status.test.ts steps.test.ts office.test.ts
.venv/bin/python -m unittest test_monitor
pnpm typecheck
pnpm build
```

查看 [详细操作说明](docs/guide.md)。欢迎 Fork 和提交改进。请注明系统版本、设备型号、复现步骤及是否做过实机验证。

## 许可与致谢

本项目原创代码采用 [MIT 许可](LICENSE)，欢迎修改、再分发和商用，请保留版权和许可声明。第三方组件遵循各自的许可。感谢 [python-miio](https://github.com/rytilahti/python-miio) 和 [Xiaomi Cloud Tokens Extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor/blob/c4db715dace9806e905153c2977608873e8ab7c9/token_extractor.py)。安装时单独下载固定版本的扫码组件，不随仓库分发。
