<p align="center">
  <img src=".github/media/mio.svg" width="206" alt="Mio みお">
</p>

<p align="center"><strong>把不同电脑上的 Codex、Claude Code 和 Antigravity 放在一个窗口里。</strong></p>

<p align="center">
  <a href="#在-mac-上安装">安装</a>　·　<a href="#接上工作站">接上工作站</a>　·　<a href="#从一段对话开始">对话与终端</a>　·　<a href="#账号池">账号池</a>　·　<a href="#接入其他客户端">接入其他客户端</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/studio-dark.png">
  <img src=".github/media/studio-light.png" alt="Mio 工作台。左侧按项目整理对话，正文旁显示排查长图重复扣费时收到的两份答复，输入框上方显示正在执行的测试。" width="100%">
</picture>

<p align="center"><sub>工作台 · 截图使用演示项目和示例数据</sub></p>

Mio 把同一项目的对话、原生终端和改动放在一起。比如，直接请负责导出的成员排查超时。它可以找熟悉重试逻辑和界面的人分别核对，收到两份结果后，在原对话里接着回答。你可以随时看谁在处理、任务交给了谁，以及哪些文件变了。

一台 Mac 就能用。也可以接入 Linux 工作站或已有的 HTTPS 网关，继续用熟悉的 Codex 或 CC Switch。

想接上工作站时，选择带模型网关的安装方式。**项目主机**决定文件在哪儿读写、命令在哪儿执行。**模型来源**决定用哪边的账号。两台电脑可以各管一件事。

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
| 打开图形界面，按项目找上次的对话 | `mio` |

两台机器各有自己的文件系统。跨机跑测试前，请先确认工作站有对应的代码和依赖。Mio 不会自动同步整个仓库。

## 在 Mac 上安装

需要 macOS 14.4 或更新版本、Xcode 命令行工具、Git、Python 3、Node.js 22.13 或更新版本和 npm。在一台 Mac 上用原生 CLI，推荐本机模式。只安装工作台服务，按需安装要用的 CLI。

~~~sh
git clone https://github.com/Amanon-666/Mio.git
cd Mio
python3 install.py --local
~~~

运行 `mio` 或从「应用程序」打开 **Mio**。按 `⌘1` 回工作台，按 `⌘,` 打开设置。本机模式下按 `⌘2` 查看登录。Claude Code 和 Antigravity 用各自的登录。Codex 对话使用工作台独立的登录目录，首次使用运行 `mio login`，之后 `mio codex` 也能用这个登录。终端仍可以选择本机默认登录。

**需要账号池、模型网关或远程工作站时**，首次安装改用 `python3 install.py`，另需 [uv](https://github.com/astral-sh/uv) 和 Codex CLI。安装器能识别 ChatGPT 内置的 Codex CLI。从「设置 → 账号与中转」或 Mac「前往」菜单切换页面。`⌘2` 打开账号池，`⌘3` 打开中转设置，`⌘4` 查看共享与设备，`⌘5` 查看监控。按 `⌘1` 回到原对话，未发出的文字和附件保留在工作台。两种安装方式都不会覆盖已有安装。

- **用个人登录**　按 `⌘K` 找「账号与启动配置」，在「登录与额度」里选本机默认登录，或添加独立登录。首次使用要在对应 CLI 完成授权。不同窗口可以选同一个登录，也可以分开。
- **额度用完了接着干**　Claude 和 Antigravity 的回复因为额度停下时，会写明几点恢复。点「19:15 继续」，到点自动接着做，也可以随时取消。急的话点「换个助手接着做」，带着这段对话的内容换一个助手开新对话。
- **用模型网关**　进「账号池 → 添加账号」，选择保存登录信息的电脑并完成授权。回到「中转设置」，选项目目录，点「打开终端」。只接入获准用于网关的服务。

在「启动配置」可以选择可信的本地配置文件。Codex 使用 TOML，Claude Code 和 Antigravity 使用 JSON。设置只影响新窗口，勾选「此目录下次沿用」可省去下次选择。

个人登录不会进入共享账号池。移除名称会保留登录文件和历史。要退出 Codex 账号，请在该窗口输入 `/logout`。默认沿用 CLI 自身的权限设置。完全访问会让工具免确认执行，只有运行设备的所有者能在本机设置，工作台只应开放给可信设备。

安装器把应用放在 `~/Applications/Mio.app`，命令放在 `~/.local/bin/mio`。如果终端找不到 `mio`，可以先用 `~/.local/bin/mio status` 检查连接。已有本机服务的 Mac 可以用 `python3 install.py --app-only` 单独安装或更新桌面窗口，保留现有后台服务。原来有看板记录的用户可以按 `⌘K` 搜索「旧版工作记录」只读查看。旧启动器和旧桌面窗口会备份到 `~/Library/Application Support/Mio/Backups`。

<details>
<summary>已有 Mio，怎样更新 Mac 版？</summary>

`--app-only` 只换桌面窗口。要更新对话、终端和网关，请先在原仓库执行 `git pull --ff-only`，让任务和中转请求结束，保存并退出终端，再退出 Mio。停止后台会中断普通终端和正在进行的请求。

~~~sh
for job in studio proxy node; do
  service="gui/$(id -u)/local.dual-next.$job"
  if launchctl print "$service" >/dev/null 2>&1; then launchctl bootout "$service"; fi
done
python3 install.py --upgrade
~~~

整版更新沿用原安装模式，保留原来的登录、对话和设备配对。更新完成后重新打开 Mio。若安装时用了 `--prepare-only`，或安装已完成但服务注册中断，运行 `python3 ~/.local/share/dual-next/clients/launch.py` 启用已安装的服务。

自己的头像和样式放在 `~/.local/state/dual-next/theme/`，更新时会自动叠加。`arts/` 里的文件覆盖同名素材，`studio.css` 用于工作台，`ui.css` 用于账号与中转页面。

</details>

## 接上工作站

1. 在已安装网关的 Mac 上配置远端。在 Linux 工作站克隆仓库并运行 `python3 install.py`。需要 Git、Python 3、uv、Codex CLI 和可用的 systemd 用户服务。要在工作台操作远端项目，还需要 Node.js 22.13 或更新版本。
2. 在 Mac 的 `~/.ssh/config` 中配置主机别名，例如 `lab`。先正常连接一次，核对主机身份，再用 `ssh -o BatchMode=yes lab hostname` 确认可以免交互登录。
3. 打开 Mio，点「模型来源」旁的 **＋**，选择「SSH 主机」和 `lab`。来源名称和标识会自动生成，下面的命令以标识 `lab` 为例。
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

## 账号池

只用一台 Mac 也能自动换号。在完整版中，点「添加账号」逐个登录到本机，把「新对话使用的来源」固定到本机，再把「本机账号池」设成「用尽再换」。这会影响使用本机池的请求，包括已授权的共享流量。可用账号受限后，允许换号的请求会选下一个账号。强绑定原账号的续接仍需等待恢复。独立 CLI 登录单独使用，不参与切换。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/pool-dark.png">
  <img src=".github/media/pool.png" alt="账号池中两台电脑的示例额度、重置时间与独立共享开关" width="100%">
</picture>

开启「自动优选」后，新对话会优先使用周额度剩得多的来源。已经聊到一半的对话会尽量沿用原来的来源，方便复用上下文缓存。想固定使用工作站，运行 `mio use lab`，用 `mio use auto` 切回自动选择。

工作台按项目归拢历史对话。可以直接续接的会话会沿用已有上下文。Antigravity 只列出命令行会话。需要接着处理桌面记录时，可先在 agy 的 /resume 中选择 Other 导入。导入后两边独立保存，后续消息不会同步。碰到原窗口占用时，先回到持有会话的窗口处理。

输入框旁的 **Mio API** 显示预计使用的账号来源，点它可以管理额度。点模型名可以查看上轮使用的模型、选择下轮模型和思考强度。要添加一台能执行命令的电脑，点侧栏主机旁的 **＋**。只想换模型服务，点模型菜单里的「接入其他 API」。

## 从一段对话开始

在左栏点「新对话」，选项目和助手。需要经常联系的对话可以留在项目里，点「设为项目成员」确认。名称和头像会自动选好，也可以自己改。打开右上角的工作区侧栏，在「成员」「文件」「改动」间切换。成员页只在实际调用后显示任务关系。文件页默认按项目显示，可以切到当前对话或全部文件。你可以直接向当前成员说明目标，也可以输入 `@` 指定接收人。

- **整理对话**　在侧栏右键点对话，或点对话右上角的「…」。置顶、群组、标记未读和移至项目只影响本机列表。移动项目不会改变执行命令的目录。误删后可从「最近删除」恢复。
- **接着做**　按 ⌘F 查找对话内容，点答复下的回复图标引用原文。在本机项目中，选「带到新对话」再选助手即可预览草稿。发送前可以移除或编辑附带的记录。点「带回」会把答复追加到原对话草稿，保留已写好的文字。
- **找人协作**　在本机已接入协作工具的 Antigravity 对话中，可以直接说「开两个 Codex Sol 对话，一个核资料，一个整理表格，再把结果汇总给我」。`mio_create` 会在同一项目里启动协作者，支持 Codex、Claude 和 Antigravity。Codex 模型简称需要唯一匹配当前可用型号。临时协作者只参与这次协作，长期使用时再设为项目成员。
- **看进度**　输入框上方显示当前动作和已用时间。宽窗口把成员答复放在正文旁边。拖左边缘调宽，双击还原，点箭头收起，点「旁注」恢复。窄分屏会把答复放回正文。可展开查看 CLI 提供的活动记录和公开摘要。上下文、缓存和速率取决于各 CLI 提供的数据。
- **收结果**　打开右栏的「资源池」，「结果与关注」优先显示报告、表格、压缩包等产出。要找协作中读过的源代码或素材，切到「全部记录」。点文件查看内容和传递经过，关注后就能在第一页找到它。
- **遇到中断**　点开出错的成员，核对原因和已交回的内容。只有确认任务未送达时才提供重新提交。送达情况不明时先查看原对话，避免重复执行。
- **核对交付**　在支持的本机 Git 项目中，点答复旁的改动可以查看任务期间有变化的文件。多人同时工作时，文件列表不能证明是谁修改的。大仓库或检查超时可能没有列表。打开项目的「改动」栏可以勾选文件提交、推送、快进拉取，或把改动丢进废纸篓。
- **指定分工**　按 `⌘K` 打开「调用图」看实际往来，或选「手动编排」自己安排交接、并行和循环。「我的模式」只保存分工和连线，复用时再选成员。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/team-dark.png">
  <img src=".github/media/team-light.png" alt="Mio 的成员面板，以任务为单位查看调用、答复和进度。" width="100%">
</picture>

<p align="center"><sub>成员面板 · 截图使用演示项目和示例数据</sub></p>

### 在项目里跑命令

在对话里按 `⌘J`，下方会打开这个项目目录的终端，用的是你自己的 shell。再按一次收起，里面的程序继续运行。`⌘T` 再开一个，`⌘W` 关掉当前这个。同一项目的对话共用这些终端，切到别的项目会换成那个项目的。

命令报错时按 `⌘L`，或点右边的「引用到对话」，刚才那条命令和它的输出会放进输入框。只想给其中几行就先选中。输出很长时会作为文本附件带上。

### 找文件

按 `⌘P` 在当前对话的项目里找文件。没输入时先列正在改的，输入后先按文件名找，再列内容里提到这个词的行，选中就在右栏打开并停在那一行。文件名后加 `:行号` 可以直接跳行，回复和终端里的 `board.js:443` 点开也会停在那一行。对话在独立分支里时，找的是那份目录。

### 边改边看网页

右栏的「网页」在 Mac 应用里直接打开正在做的页面，比如 `localhost:5173`。终端和回复里的本机地址点一下就会打开在这里，其他网址仍用浏览器打开。每个项目各记各的地址，可以切到手机宽度，右键能打开网页检查器。

点「圈选」，再点网页上的一个元素，或拖出一块区域，截图和它在页面里的位置会一起放进当前对话的输入框。开发模式下的 React、Vue、Svelte 页面还会带上对应的源文件。写上要改什么再发送，Mio 不会自己发出去。页面报错或请求失败时，旁边会出现报错数量，点一下把报错放进输入框。前面是终端里的助手时，这些内容会粘贴到它的输入行。

### 同时开几个对话

按 `⌘⇧U` 去下一个停下来的对话。先去等你允许或回答的，再去没完成的，最后是没看过的新回复，终端里的助手也算在内。`⌘K` 打开时会先列出它们。有对话等你处理时，Dock 图标会显示数量，左栏收起后展开按钮上会有一个点。

几个助手要同时改一个项目时，在新对话的项目名旁边选「新的独立分支」。发出第一条消息后，Mio 会从当前提交分出一个 `mio/` 开头的分支，放进 `~/.mio/worktrees` 里单独的一份目录，助手只改那一份。对话仍列在原项目下，标题旁有分支标记。`.gitignore` 忽略的文件默认不会带过去。需要 `.env` 这类文件时，在项目里建一个 `.worktreeinclude`，按 `.gitignore` 的写法列出来。

项目没有用 Git 时，改动栏列出这段对话改过的文件，和动手之前的内容对照，同样可以批注和丢弃。只有助手直接编辑的文件会列出来，它用命令生成的不会。

改动栏分两段：没提交的文件，和已经提交、还没合回的文件，助手自己提交过的也能在这里看完再合。提交说明可以自己写，也可以点「写说明」让这段对话的助手看着选中的改动起草，改好再提交。提交后点「合回」并入原来的分支。想走 PR 就先点「推送分支」，再点「开 PR」，会打开 GitHub 的新建页。有冲突时两边都保持原样，可以让助手先在独立分支里解决。用完点「删除这份目录」：已经合回的连分支一起删，没合回的把目录移到废纸篓，分支留着。

### 同时看多个终端

点左侧[终端](http://127.0.0.1:19421/#terminals)接回已打开的窗口，点终端旁的返回箭头回到原对话或原分屏。排列按钮提供自动、竖排、横排、平铺、堆叠和标签页。可以拖动标题拆分或合并标签，双击标题放大、还原。按 `⌘K` 可搜索已收起的窗口或新建终端。

从对话标题栏点「终端」会在当前标签切换。切走再选这段对话，会回到同一个运行中的终端。点「对话」可主动切回。CLI 仍在写入时，回到原终端继续输入。滚轮只操作指针所在的窗口。

默认安装通过 node-pty 运行终端。收起窗口后进程继续运行，重启工作台后台服务会中断这些终端。需要跨重启接回时，用 `python3 install.py --with-herdr` 安装 [Herdr Core](https://herdr.dev/core/)。已有 Core 的安装升级时会保留它。授权和登录仍在对应窗口完成。

侧栏按协作关系缩进成员，称呼和头像在标签页与成员面板中保持一致。新组按助手类型从 1 编号。编辑成员时可点头像选推荐称呼。成员面板展示每次委派、回执和发起人。原 Codex 对话断开时，可点成员头像选「接回」。只有原会话和登录匹配才会恢复身份，旧任务不会自动重发。

成员通过 `mio_state` 查看进度，`mio_ask` 可以一次交给多位成员不同任务，结果回到发起窗口。`mio_share` 把资料留给指定的话题成员，`mio_find` 按需查找。默认每组可以发起 12 次成员请求和流程投递，可在偏好里调整。实际 token 消耗取决于每个窗口处理的内容。

拖动左栏右边缘调宽，双击恢复默认。点终端或对话中的文件链接，可以在右栏开多个标签页，预览 Markdown、PDF、Word（.docx）或 HTML。工作台按该窗口所在设备的项目目录查找。

左下角的太阳或月亮可以切换明暗，旁边的箭头可以选配色或跟随系统。工作台和网关在同一浏览器、同一主机名下会沿用这套设置。

本机图形对话会按会话加载成员工具，Antigravity 无需修改全局配置。从 Mio 打开的 Codex 和 Claude Code 终端也会自动加载。要在 Antigravity 原生终端中发起请求，在安装了它的 Mac 上运行一次下面的命令，然后重开 AGY 终端。它会在用户配置中注册一个 MCP 服务，从 Mio 以外启动的 AGY 看不到这组工具。运行 `agy mcp remove mio_team` 可移除注册。

```sh
agy mcp add mio_team "$(command -v node)" "$HOME/.local/share/dual-next/studio/agent/shared/team-mcp.cjs"
```

## 接入其他客户端

- **本机应用**　运行 `mio access`，打开「中转设置」下的「接入其他本机应用」。支持 Responses 的客户端可以使用 `http://127.0.0.1:19420/v1` 和页面里的本机密钥。
- **已有 HTTPS 网关**　在「模型来源」旁点 **＋**，选择「HTTPS 网关」，填入地址和密钥。这个入口只调用模型。
- **另一台设备**　需要先配置独立的共享入口。在「共享与设备」选择允许使用的账号，给每台电脑生成一份配置。可以复制 CC Switch 导入链接，也可以下载「专属接入包」。在装有 Codex CLI 的电脑上解压，打开 [Mio.command](clients/portable/Mio.command)（macOS）、[Mio.cmd](clients/portable/Mio.cmd)（Windows）或 [Mio.sh](clients/portable/Mio.sh)（Linux）。它会自动导入配置，之后用 `/model` 切换模型。

### 已经在用 CC Switch？

在「中转设置」选默认模型，点 **导入 CC Switch**，再到 CC Switch 的 Codex 页启用 Mio。用 WebSocket 直连时，关闭 Codex 的本地代理接管。选择 Fast 会请求优先处理，实际速度取决于上游。

- **新设备**　CC Switch 4.0.10 起可以用导入链接。Mac 版 3.20.1 先在 CC Switch 开启保留官方登录，再运行专属包里的「导入 CC Switch」，这样能保留模型目录和 WebSocket 设置。
- **已有设备**　在「共享与设备」找到原设备，点 **更新连接**。Mac 版 3.20.1 运行更新包里的「更新 Mio 连接」，其他版本按页面提示更新原供应商。重新应用配置即可，原密钥继续有效。
- **接着聊**　原来的 Mio 对话直接打开。要把官方登录的旧对话交给 Mio，启用新配置后，运行专属包或更新包里的 **接续 Codex 对话**（Node.js 20+）。输入标题搜索，按序号打开。相同供应商用 Codex 的 `resume`，不同供应商用 [`fork`](https://learn.chatgpt.com/docs/app-server) 带上历史新建分支。原记录保留，下一次提问会把所需的历史发往当前网关。

**专属 ZIP 和导入链接都含有设备密钥。** 只交给对应的设备使用，导入后妥善保管或删除 ZIP。通用包不带密钥。设备停用时，在「共享与设备」下按名称撤销即可。工作台和账号管理页只供本机使用，请勿把它们直接暴露到公网。

## 工作台如何运行

| 用户操作 | 负责的组件 |
| --- | --- |
| 打开工作台、切换窗口 | [Mac 客户端](clients/Mio.swift) 承载界面。[窗口布局](studio/windows.js) 保存分栏和标签，[工作台](studio/board.js) 将对话或终端挂到当前标签。 |
| 输入消息、查看过程 | [对话层](studio/conversations.js) 对接各 CLI 的会话和历史。[消息层](studio/messages.js) 负责展示文本、文件和协作结果，保留原文。 |
| 发起协作、核对交付 | [MCP 工具](studio/team-mcp.cjs) 接收请求，[协作服务](studio/team.cjs) 检查成员和任务范围、记录往来，[文件记录](studio/file-ledger.cjs) 索引涉及的资料。[侧栏](studio/side.js) 统一管理成员、资源池和改动的打开与切换。 |
| 选择执行设备和模型 | [安装程序](studio/install.py) 在固定版本的 Remote Codex 上装配工作台。执行设备负责项目文件与进程。本机模式向原生 CLI 请求模型列表，网关模式由模型网关负责账号和请求路由。 |

## 鸣谢

Mio 的工作台基于 [Remote Codex](https://github.com/lanchoxie/remote_codex)，模型节点使用 [codex-lb](https://github.com/Soju06/codex-lb)。界面使用 [Lucide](https://lucide.dev/) 图标和 [Nunito、霞鹜 975 圆](ui/arts/fonts) 字体。成员工具使用 [agent-common](https://github.com/keshrath/agent-common) 的 MCP 通信模块，终端适配与脱敏规则移植自 [Relay](https://github.com/thesahibnanda-max/relay)，空闲时投递的设计也参考了 [hcom](https://github.com/aannoo/hcom)。

分屏由 [Dockview Core](https://github.com/dockview/dockview) 管理，终端使用 [node-pty](https://github.com/microsoft/node-pty) 和 [xterm.js](https://github.com/xtermjs/xterm.js)，跨重启接回可选用 [Herdr Core](https://github.com/herdrdev/herdr-core)，代码差异由 [Pierre Diffs](https://diffs.com) 渲染。公开版的成员头像和品牌图标见[素材说明](ui/arts/people/NOTICE.lorelei)。手动画布使用 [Drawflow](https://github.com/jerosoler/Drawflow) 和 [Dagre](https://github.com/dagrejs/dagre)，圆角连线改编自 [xyflow](https://github.com/xyflow/xyflow) 的路径计算。流程的完成判断和任务摘要改编自 [Orca](https://github.com/stablyai/orca/tree/beabd15f6219f542ae76a0d26b02062db0cfca07)，回复引用逻辑改编自 [Orca 的原生对话组件](https://github.com/stablyai/orca/blob/b1245c525c590e5df8108eefd878749a1f8438c4/src/renderer/src/components/native-chat/composer/reply/native-chat-reply-quote.ts)，窗口定位参考 [Herdr](https://herdr.dev/tui/docs/agents/)。感谢这些项目的作者和维护者。
