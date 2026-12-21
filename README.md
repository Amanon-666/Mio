<p align="center">
  <img src=".github/media/mio.svg" width="206" alt="Mio みお">
</p>

<p align="center"><strong>把不同电脑上的 Codex、Claude Code 和 Antigravity 放在一个窗口里。</strong></p>

<p align="center">
  <a href="#在-mac-上安装">安装</a>　·　<a href="#接上工作站">接上工作站</a>　·　<a href="#在几个终端里一起做事">终端协作</a>　·　<a href="#账号与额度">账号与额度</a>　·　<a href="#接入其他客户端">接入其他客户端</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/studio-dark.png">
  <img src=".github/media/studio-light.png" alt="Mio 工作台。左侧按项目整理对话，右侧展示一次长图导出超时排查、执行过的命令和测试结果。" width="100%">
</picture>

<p align="center"><sub>工作台 · 截图使用演示项目和示例数据</sub></p>

Mio 是一套可以自己部署的终端协作台和模型网关。比如，左边的 Codex 刚修好一个超时问题，你想让右边的 Antigravity 再查一遍。点「一起处理」，两个助手就能在各自的原会话里问答，你能看到它们在做什么，随时可以接手。

一台 Mac 就能用。也可以接入 Linux 工作站或已有的 HTTPS 网关，继续用熟悉的 Codex 或 CC Switch。

Mio 把这两个选择分开了。**项目主机**决定文件在哪儿读写、命令在哪儿执行。**模型来源**决定用哪边的账号。两台电脑可以各管一件事。

假设工作站叫 `lab`。想用它的账号改本地项目，在 Mac 的项目目录里运行这一条就行。

```sh
mio codex --source lab
```

Codex 仍在 Mac 上运行，改动直接出现在你的编辑器里。

| 想做的事 | 在 Mac 上运行 |
| --- | --- |
| 继续改本地项目，让 Mio 挑账号 | `mio codex` |
| 打开工作站上的项目，用 Mac 的账号 | `mio codex --host lab --source mac -C /home/me/project` |
| 以本机为主，允许 Codex 通过 SSH 操作工作站 | `mio codex --both lab` |
| 打开图形界面，按项目找上次的对话 | `mio studio` |

两台机器各有自己的文件系统。跨机跑测试前，请先确认工作站有对应的代码和依赖。Mio 不会自动同步整个仓库。

## 在 Mac 上安装

一台 Mac 就能开始。先装好 Git、Python 3、[uv](https://github.com/astral-sh/uv)、Node.js 22 或更新版本，以及 Codex CLI。

```sh
git clone https://github.com/Amanon-666/Mio.git
cd Mio
python3 install.py
```

从「应用程序」打开 **Mio**。按 `⌘1` 进入协作台，按 `⌘2` 切到模型网关。切换时终端保持运行。

- **先用自己的 Codex**。进「工作台 → 协作台」，点右上角的设备名，在「Codex 登录与额度」里选「运行设备的 Codex 配置」。你也可以在协作台按 `⌘K`，搜索「管理个人登录」，为不同项目添加独立登录。
- **通过网关调用模型**。进「账号池 → 网关登录」，选择来源并完成授权。回到「客户端接入」，选项目目录，点「打开终端」。只接入获准用于网关的服务。

Mac 上的独立登录在原生 Codex 中授权，每个登录单独保存凭据和历史。选择只影响该项目新开的本机终端，个人额度不会进入网关。在对应的 Codex 里用 `/status` 查额度、`/resume` 找历史、`/logout` 退出登录。移除 Mio 中的名称会保留本机登录文件。能访问工作台的设备也能操作这些终端，请只向受信任的设备开放。

安装器把应用放在 `~/Applications/Mio.app`，命令放在 `~/.local/bin/mio`。如果终端找不到 `mio`，可以先用 `~/.local/bin/mio status` 检查连接。已有本机服务的 Mac 可以用 `python3 install.py --app-only` 单独安装桌面窗口。它需要 macOS 14.4 或更新版本和 Xcode 命令行工具。原来的浏览器启动器会保留，新窗口叫「Mio 协作台」。

## 接上工作站

1. 在 Linux 工作站上也运行上面的克隆和安装命令。需要 Git、Python 3、uv、Codex CLI 和可用的 systemd 用户服务。要在工作台操作远端项目，还需要 Node.js 22 或更新版本。
2. 在 Mac 的 `~/.ssh/config` 中配置主机别名，例如 `lab`。先正常连接一次，核对主机身份，再用 `ssh -o BatchMode=yes lab hostname` 确认可以免交互登录。
3. 打开 Mio，点「模型来源」旁的 **＋**，选择「SSH 主机」和 `lab`。把「自定义来源标识」设为 `lab`，上面的命令就能直接用。
4. 到「账号池」登录工作站上的账号。只用它的模型，到这里就够了。要读写远端文件或执行命令，再到该主机点「接入工作台」。

**只把自己信任的电脑接入工作台。** 配对后，远端可以通过 SSH 调用你的个人模型网关。要给另一台设备分配模型额度，可以单独签发设备密钥。

<details>
<summary>换了网络，怎么找到同一台机器？</summary>

在「模型来源」里选中工作站，打开「管理线路」。新增地址时 Mio 会单独测试，调整优先级会在下次连接时生效。

| 手头有什么 | 选择哪条线路 |
| --- | --- |
| 在同一个路由器下，或已有直达地址 | IP 或域名，可带 SSH 端口，例如 `lab.local:2222` |
| 两台电脑已加入同一私网 | 虚拟局域网，填写 Tailscale、ZeroTier 或 WireGuard 地址 |
| 有一台能访问内网的服务器 | SSH 跳板服务器，选择本机已配置的跳板别名，再填目标主机的内网地址 |
| 已配置独立的 Cloudflare Access SSH 域名 | 先在本机给 cloudflared 登录授权，再添加该域名 |

已有配对私网的节点还能选择自动穿透或加密中继。首次安装不会替你加入私网或开通公网隧道。连接断开后，可以在 Mac 运行 `mio reconnect lab`，再用 `mio status` 查看结果。

</details>

## 账号与额度

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/pool-dark.png">
  <img src=".github/media/pool.png" alt="账号池中两台电脑的示例额度、重置时间与独立共享开关" width="100%">
</picture>

开启「自动优选」后，新对话会优先使用周额度剩得多的来源。已经聊到一半的对话会尽量沿用原来的来源，方便复用上下文缓存。想固定使用工作站，运行 `mio use lab`，用 `mio use auto` 切回自动选择。

工作台按项目归拢历史对话。点开一条，输入下一句，Mio 会在工作副本里恢复原线程。之后在工作台聊的内容保存在这份副本里，原来的桌面端记录保持不变。

输入框旁的 **Mio API** 显示预计使用的账号来源，点它可以管理额度。点模型名可以查看上轮使用的模型、选择下轮模型和思考强度。要添加一台能执行命令的电脑，点侧栏主机旁的 **＋**。只想换模型服务，点模型菜单里的「接入其他 API」。

## 在几个终端里一起做事

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/team-dark.png">
  <img src=".github/media/team-light.png" alt="Mio 终端协作示例。左侧 Codex 修改导出队列，右侧 Antigravity 检查取消任务时的行为，底部显示请求方向。" width="100%">
</picture>

<p align="center"><sub>协作台 · 浅色为「和纸」，深色为「常青」。截图中的项目与终端内容均为演示数据。</sub></p>

打开[协作台](http://127.0.0.1:19421/#windows)，选一个助手开终端，再点 **新终端** 加一个队友。已经有合适的对话？按 `⌘K` 搜标题或项目名，也可以找回已收起的窗口。

点 **一起处理**，选好窗口，写一句任务，点 **开始协作**。例如「检查这次改动。请另一位助手独立复核最容易出错的地方，有分歧再讨论，最后把结论给我。」

任务先交给一个助手。它能看到队友所在的项目、忙闲状态和能识别的模型名，再决定要请谁帮忙。提问会出现在对方的原生终端里，答复直接返回发起方。你也可以留空任务，点 **连接窗口**，之后再从任一终端发起协作，或点 **交代任务**。单纯连接窗口不会调用模型。

想听两份独立意见，点 **交代任务 → 同时发给…**，勾选窗口。想让一位助手分工，就选 **自主分工**，告诉它「请两位队友并行复核，一位看推导，一位看配图，收齐后给我一份修改清单」。在「记录」里展开这一轮，就能看到每个人接到什么、谁已经回复。如果发起方先结束了这一轮，Mio 会等原窗口空闲后送回未读结果，让它继续处理。原生授权和未发送的草稿仍由你处理。

助手一次调用 `mio_ask` 就能给多个窗口派不同的任务。默认各自直连，传入 `shared` 时，只有发起方和收件人能查到该话题下的背景、分工与答复。`mio_share` 可以单独留资料，`mio_find` 可以先查摘要再取原文。单独分享和查找不唤醒队友。协作记录随组队保存在内存里。

点协作栏里的「记录」可以看直连问答和各个话题。原生 CLI 要求授权时，点标有「待确认」的窗口处理。组内默认可向队友发起 12 次请求，在「协作偏好」中可更改。每次请求消耗的 token 取决于实际任务。

选「竖排」让每个终端占满宽度。在标题栏或窗口边缘滚动可以上下切换，在已聚焦的终端里滚动可以读它自己的输出。拖动分隔线调整大小，双击均分。左栏可拖动排序或锁定窗口。收起窗口会保留进程，断开协作会停止后续投递。重启工作台会结束终端进程和当前组队。

拖动左栏右边缘调宽，双击恢复默认。点终端输出里的 Markdown、PDF 路径或聊天中的文件链接，文件会在右侧打开，按该窗口所在设备的项目目录查找。

左下角的太阳或月亮可以切换明暗，旁边的箭头可以选配色或跟随系统。工作台和网关在同一浏览器、同一主机名下会沿用这套设置。

从 Mio 打开的 Codex 和 Claude Code 终端会自动加载协作工具。要让 Antigravity CLI 也能发起请求，在安装了它的 Mac 上运行一次下面的命令，然后重开 AGY 终端。它会在用户配置中注册一个 MCP 服务，从 Mio 以外启动的 AGY 看不到这组工具。运行 `agy mcp remove mio_team` 可移除注册。

```sh
agy mcp add mio_team "$(command -v node)" "$HOME/.local/share/dual-next/studio/agent/shared/team-mcp.cjs"
```

## 接入其他客户端

- **本机应用**　运行 `mio access`，展开「本机 API 配置」。支持 Responses 的客户端可以使用 `http://127.0.0.1:19420/v1` 和页面里的本机密钥。
- **已有 HTTPS 网关**　在「模型来源」旁点 **＋**，选择「HTTPS 网关」，填入地址和密钥。这个入口只调用模型。
- **另一台设备**　需要先配置独立的共享入口。在「账号池」选择愿意共享的账号，回到「客户端接入」，给每台电脑生成一份配置。可以复制 CC Switch 导入链接，也可以下载「专属接入包」。在装有 Codex CLI 的电脑上解压，打开 [Mio.command](clients/portable/Mio.command)（macOS）、[Mio.cmd](clients/portable/Mio.cmd)（Windows）或 [Mio.sh](clients/portable/Mio.sh)（Linux）。它会自动导入配置，之后用 `/model` 切换模型。

### 已经在用 CC Switch？

在「客户端接入」选默认模型，点 **导入 CC Switch**，再到 CC Switch 的 Codex 页启用 Mio。用 WebSocket 直连时，关闭 Codex 的本地代理接管。选择 Fast 会请求优先处理，实际速度取决于上游。

- **新设备**　CC Switch 4.0.10 起可以用导入链接。Mac 版 3.20.1 先在 CC Switch 开启保留官方登录，再运行专属包里的「导入 CC Switch」，这样能保留模型目录和 WebSocket 设置。
- **已有设备**　在「设备密钥」找到原设备，点 **更新连接**。Mac 版 3.20.1 运行更新包里的「更新 Mio 连接」，其他版本按页面提示更新原供应商。重新应用配置即可，原密钥继续有效。
- **接着聊**　原来的 Mio 对话直接打开。要把官方登录的旧对话交给 Mio，启用新配置后，运行专属包或更新包里的 **接续 Codex 对话**（Node.js 20+）。输入标题搜索，按序号打开。相同供应商用 Codex 的 `resume`，不同供应商用 [`fork`](https://learn.chatgpt.com/docs/app-server) 带上历史新建分支。原记录保留，下一次提问会把所需的历史发往当前网关。

**专属 ZIP 和导入链接都含有设备密钥。** 只交给对应的设备使用，导入后妥善保管或删除 ZIP。通用包不带密钥。设备停用时，在「设备密钥」下按名称撤销即可。工作台和账号管理页只供本机使用，请勿把它们直接暴露到公网。

## 鸣谢

Mio 的工作台基于 [Remote Codex](https://github.com/lanchoxie/remote_codex)，模型节点使用 [codex-lb](https://github.com/Soju06/codex-lb)。界面使用 [Lucide](https://lucide.dev/) 图标和 [Nunito、霞鹜 975 圆](ui/arts/fonts) 字体。协作工具使用 [agent-common](https://github.com/keshrath/agent-common) 的 MCP 通信模块，终端适配与脱敏规则移植自 [Relay](https://github.com/thesahibnanda-max/relay)，空闲时投递的设计也参考了 [hcom](https://github.com/aannoo/hcom)。感谢这些项目的作者和维护者。
