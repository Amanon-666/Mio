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

Mio 是一套可以自己部署的终端协作台和模型网关。你可以在同一页打开多个原生 CLI，直接对话，也可以把窗口连起来。比如一个窗口修改导出队列，另两个分别验证重试和界面状态。两份结果回到最初的终端后，它再汇总答复。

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

- **用个人登录**　按 `⌘K` 找「账号与启动配置」，在「登录与额度」里选本机默认登录，或添加独立登录。首次使用要在对应 CLI 完成授权。不同窗口可以选同一个登录，也可以分开。
- **用模型网关**　进「账号池 → 添加网关账号」，选择来源并完成授权。回到「客户端接入」，选项目目录，点「打开终端」。只接入获准用于网关的服务。

在「启动配置」可以选择可信的本地配置文件。Codex 使用 TOML，Claude Code 和 Antigravity 使用 JSON。设置只影响新窗口，勾选「此目录下次沿用」可省去下次选择。

个人登录不会进入共享账号池。移除名称会保留登录文件和历史。要退出 Codex 账号，请在该窗口输入 `/logout`。默认沿用 CLI 自身的权限设置。完全访问会让工具免确认执行，只有运行设备的所有者能在本机设置，工作台只应开放给可信设备。

安装器把应用放在 `~/Applications/Mio.app`，命令放在 `~/.local/bin/mio`。如果终端找不到 `mio`，可以先用 `~/.local/bin/mio status` 检查连接。已有本机服务的 Mac 可以用 `python3 install.py --app-only` 单独安装或更新桌面窗口。它需要 macOS 14.4 或更新版本和 Xcode 命令行工具。旧启动器和旧版协作台会备份到 `~/Library/Application Support/Mio/Backups`，更新后直接打开 Mio。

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
  <img src=".github/media/team-light.png" alt="Mio 协作画布。导出队列把工作分别交给回归测试和界面状态，右侧群聊展示两份结果和汇总。" width="100%">
</picture>

<p align="center"><sub>协作台 · 浅色为「和纸」，深色为「常青」。截图中的项目与终端内容均为演示数据。</sub></p>

打开[协作台](http://127.0.0.1:19421/#windows)，点 **新终端** 加入队友。按 ⌘K 可以找回已有对话和收起的窗口。窗口标题里的设备和账号对应当前 CLI，切换页面会保留终端。

- **临时请人帮忙**　在窗口页点「交代任务」，选择接收窗口，写下目标。可让一位队友自主分工，或选择「同时发送」收集独立意见。任务留空可以只组队。
- **安排交接**　切到[画布](http://127.0.0.1:19421/#board)，从卡片右边缘拖到下一位队友。可分别连给多位，也可让多条线汇入一个窗口。点铅笔写分工。输入目标再点「运行流程」才会派发。收到上游结果后，下一步在对应的原生终端中执行。双击卡片可以接管对话。
- **让结果回来**　只有一个起点时，可以选「交回起点」，设置轮数和可选的提前结束条件。只有所有末端都表明条件满足，才会提前结束。暂停会拦住后续投递，已提交的工作仍能在原窗口完成。
- **下次复用**　在「协作模式」里给当前分工和连线命名。模式保存在当前客户端，下次由你重新选择每个位置的窗口。不会自动保存模型、登录身份或聊天记录。

群聊按轮显示交接和答复，点摘要展开原文，输入 `@` 定向追问。摘要在本机提取。共享区可把背景资料只留给指定成员。终端需要登录、授权或处理菜单时，点「需要我」定位。Mio 不会代按原生授权按钮。

组内助手通过 `mio_state` 查看分工、依赖和进度。一次 `mio_ask` 可以给多个窗口分配不同任务，结果自动回到发起窗口。`mio_share` 留下资料，`mio_find` 按权限查摘要和原文。查阅资料、组队和画线不会唤醒模型。默认每组的队友请求和流程投递共用 12 次上限，可在协作偏好中调整。这是投递次数，实际 token 消耗取决于各个 CLI 的任务与上下文。

选「竖排」或「横排」可滚动浏览终端。左栏可拖动排序和锁定窗口。拖动分隔线调整大小，双击均分。收起窗口保留进程，重启工作台会结束终端进程和内存里的组队记录。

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

Mio 的工作台基于 [Remote Codex](https://github.com/lanchoxie/remote_codex)，模型节点使用 [codex-lb](https://github.com/Soju06/codex-lb)。界面使用 [Lucide](https://lucide.dev/) 图标和 [Nunito、霞鹜 975 圆](ui/arts/fonts) 字体。协作工具使用 [agent-common](https://github.com/keshrath/agent-common) 的 MCP 通信模块，终端适配与脱敏规则移植自 [Relay](https://github.com/thesahibnanda-max/relay)，空闲时投递的设计也参考了 [hcom](https://github.com/aannoo/hcom)。

画布使用 [Drawflow](https://github.com/jerosoler/Drawflow) 和 [Dagre](https://github.com/dagrejs/dagre)，圆角连线改编自 [xyflow](https://github.com/xyflow/xyflow) 的路径计算。流程的完成判断和任务摘要改编自 [Orca](https://github.com/stablyai/orca/tree/beabd15f6219f542ae76a0d26b02062db0cfca07)，窗口定位参考 [Herdr](https://herdr.dev/tui/docs/agents/)。感谢这些项目的作者和维护者。
