import AppKit
import UserNotifications
import WebKit
#if canImport(Translation) && compiler(>=6.2)
import Translation

// Translation is requested by a visible disclosure only. Never prompt for
// a model download, send text off-device or rewrite a stored conversation.
@available(macOS 26.0, *)
@MainActor
private enum SummaryTranslator {
    private static let source = Locale.Language(identifier: "en")
    private static let target = Locale.Language(identifier: "zh-Hans")
    private static let session = TranslationSession(installedSource: source, target: target)

    static func translate(_ text: String, reply: @escaping @MainActor (Any?, String?) -> Void) {
        Task {
            guard await LanguageAvailability().status(from: source, to: target) == .installed else {
                reply(nil, "本机缺少英中翻译语言包")
                return
            }
            do {
                let response = try await session.translate(text)
                reply(response.targetText, nil)
            } catch {
                reply(nil, "本机翻译暂不可用")
            }
        }
    }
}
#endif

// Both views use WebKit's persistent store. Theme cookies span the ports,
// while each page keeps its own session storage and live connections.
enum Page: Int {
    case workspace = 19421
    case gateway = 19420

    var home: URL {
        URL(string: "http://127.0.0.1:\(rawValue)/")!
    }

    var start: URL { self == .gateway ? URL(string: "#pool", relativeTo: home)!.absoluteURL : home }
    var title: String { self == .workspace ? "Mio" : "Mio · 账号与连接" }

    static func conversation(_ id: String) -> URL? {
        // Treat the conversation key as one encodeURIComponent segment.
        // The page resolves it against its own roster, never as a URL.
        let parts = id.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        guard parts.count == 3, ["codex", "claude", "agy"].contains(parts[0]),
              !parts[1].isEmpty, !parts[2].isEmpty, id.count <= 512,
              id.rangeOfCharacter(from: .controlCharacters) == nil,
              let key = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "#chat/" + key, relativeTo: Page.workspace.home)?.absoluteURL
    }

    static func local(_ url: URL) -> Page? {
        guard url.scheme == "http", url.host == "127.0.0.1", url.user == nil,
              url.password == nil, let port = url.port else { return nil }
        return Page(rawValue: port)
    }
}

// Match clients/launch.py before asking launchd to start anything. In
// particular, never unload a job or use kickstart -k on a live workspace.
struct LocalServices {
    private let home = FileManager.default.homeDirectoryForCurrentUser
    private let domain = "gui/\(getuid())"
    private let jobs = [("node", "gateway/node.py"), ("studio", "studio/run.py"), ("proxy", "gateway/proxy.py")]

    func startCommand(_ name: String, script: String, plist: [String: Any], status: String?) -> [String]? {
        let root = home.appendingPathComponent(".local/share/dual-next").path
        let label = "local.dual-next." + name
        let path = home.appendingPathComponent("Library/LaunchAgents/\(label).plist").path
        let python = root + "/.venv/bin/python"
        guard plist["Label"] as? String == label, plist["Program"] == nil,
              plist["ProgramArguments"] as? [String] == [python, "-B", root + "/" + script] else { return nil }
        guard let status else { return ["bootstrap", domain, path] }
        let lines = status.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
        guard lines.contains("path = " + path), lines.contains("program = " + python), lines.contains(root + "/" + script),
              !lines.contains("state = running"), !lines.contains(where: { $0.hasPrefix("pid = ") }) else { return nil }
        return ["kickstart", domain + "/" + label]
    }

    private func launchctl(_ arguments: [String]) throws -> String? {
        let job = Process(), output = Pipe()
        job.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        job.arguments = arguments
        job.standardOutput = output
        job.standardError = FileHandle.nullDevice
        try job.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        job.waitUntilExit()
        if job.terminationStatus == 0 { return String(decoding: data, as: UTF8.self) }
        if arguments.first == "print" && job.terminationStatus == 113 { return nil } // no such service
        throw NSError(domain: "launchctl", code: Int(job.terminationStatus))
    }

    private func readiness(_ session: URLSession) async -> (gateway: Bool, studio: Bool) {
        let url = Page.gateway.home.appendingPathComponent("control/ready")
        var request = URLRequest(url: url)
        request.setValue("1", forHTTPHeaderField: "X-Dual")
        request.setValue("http://127.0.0.1:19420", forHTTPHeaderField: "Origin")
        // The gateway checks the studio's /health and X-Dual-Pid for us.
        if let (data, response) = try? await session.data(for: request),
           (response as? HTTPURLResponse)?.statusCode == 200,
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return (true, object["studio"] as? String == "http://127.0.0.1:19421/")
        }
        // A paired desktop can expose only the workspace through its tunnel.
        let health = URL(string: "http://127.0.0.1:19421/health")!
        let reply = try? await session.data(from: health).1 as? HTTPURLResponse
        return (false, reply?.statusCode == 200 && reply?.value(forHTTPHeaderField: "X-Dual-Pid") != nil)
    }

    func ensure() async throws -> Bool {
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForResource = 2
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        let initial = await readiness(session)
        for (name, script) in jobs {
            if (name == "studio" && initial.studio) || (name == "proxy" && initial.gateway) { continue }
            let label = "local.dual-next." + name
            let url = home.appendingPathComponent("Library/LaunchAgents/\(label).plist")
            guard let data = try? Data(contentsOf: url),
                  let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { continue }
            let status = try launchctl(["print", domain + "/" + label])
            if let command = startCommand(name, script: script, plist: plist, status: status) {
                _ = try launchctl(command)
            }
        }
        if initial.studio { return true }
        let deadline = ContinuousClock.now + .seconds(10)
        repeat {
            try await Task.sleep(for: .milliseconds(300))
            if await readiness(session).studio { return true }
        } while .now < deadline
        return false
    }
}

// WebKit knows which header pixels are controls. AppKit needs the original
// mouse-down event to move the window, including between desktop spaces.
final class MioWindow: NSWindow {
    private var headerPress: NSEvent?
    private var releasedAt: NSPoint?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown {
            headerPress = frame.height - event.locationInWindow.y <= 52 ? event : nil
            releasedAt = nil
        } else if event.type == .leftMouseUp, headerPress != nil {
            releasedAt = event.locationInWindow
        }
        super.sendEvent(event)
    }

    func dragHeader(at point: NSPoint) {
        guard let event = headerPress, !styleMask.contains(.fullScreen),
              abs(point.x - event.locationInWindow.x) <= 1,
              abs(point.y - (frame.height - event.locationInWindow.y)) <= 1 else { return }
        headerPress = nil
        if event.clickCount == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": performMiniaturize(nil)
            case "None": break
            default: performZoom(nil)
            }
        } else if let end = releasedAt {
            // A short trackpad gesture can finish before WebKit returns its hit
            // test. The window server can only track a drag while still pressed.
            let dx = end.x - event.locationInWindow.x, dy = end.y - event.locationInWindow.y
            if hypot(dx, dy) >= 3 {
                setFrame(constrainFrameRect(frame.offsetBy(dx: dx, dy: dy), to: screen), display: true)
            }
        } else {
            performDrag(with: event)
        }
    }
}

@main
@MainActor
final class Mio: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                 WKDownloadDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply,
                 NSMenuItemValidation, NSOpenSavePanelDelegate, UNUserNotificationCenterDelegate,
                 NSSharingServicePickerDelegate {
    // Only the primary controller owns services, notifications and the menu
    // bar. Each window owns its two documents, first responder and history.
    private weak var primary: Mio?
    private var children = [Mio]()
    private var front: Mio { NSApp.mainWindow?.delegate as? Mio ?? self }
    private var sharePicker: NSSharingServicePicker?
    private let window = MioWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840),
                                   styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                                   backing: .buffered, defer: true)
    private let windowedToolbar = NSToolbar()
    private var pages: [Page: WKWebView] = [:]
    private var current = Page.workspace
    private var firstLoads: [Page: URL] = [:]
    private var opening: Page?
    private let progress = NSProgressIndicator()
    private struct Visit: Equatable {
        let page: Page
        let slot: Int?
    }
    private var lastSlot: [Page: Int] = [:]
    private var trail = [Visit]()
    private var cursor = -1
    private var navigating: UUID?
    private var loginPopup: WKWebView?
    private var notificationTarget: (id: String, event: [String: String])?
    private var dockInbox: [[String: Any]] = []
    private var authorization: Task<Bool, Error>?
    private let connecting = NSTextField(labelWithString: "正在连接 Mio…")

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let delegate = Mio()
        app.delegate = delegate
        // A notification click can be the event that launches Mio.
        UNUserNotificationCenter.current().delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        prepareWindow()
        NSApp.activate()
        connect()
    }

    private func prepareWindow(after source: NSWindow? = nil) {
        window.delegate = self
        window.tabbingMode = .disallowed
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        // AppKit positions its own traffic lights on the 52 pt header baseline.
        window.toolbarStyle = .unified
        window.toolbar = windowedToolbar
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 920, height: 540)
        if let source {
            let frame = source.frame
            if !source.styleMask.contains(.fullScreen) { window.setContentSize(frame.size) }
            window.cascadeTopLeft(from: NSPoint(x: frame.minX + 24, y: frame.maxY - 24))
        } else {
            window.center()
            window.setFrameAutosaveName("Mio")
        }
        window.title = "Mio"
        connecting.sizeToFit()
        connecting.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        let bounds = window.contentView!.bounds
        connecting.setFrameOrigin(NSPoint(x: bounds.midX - connecting.frame.midX, y: bounds.midY - connecting.frame.midY))
        window.contentView!.addSubview(connecting)
        window.makeKeyAndOrderFront(nil)
    }

    private func openWindow(_ url: URL) {
        let owner = primary ?? self
        let next = Mio()
        next.primary = owner
        owner.children.append(next)
        next.prepareWindow(after: window)
        next.show(.workspace, destination: url)
    }

    func windowWillClose(_ notification: Notification) {
        sharePicker?.close()
        guard let primary else { return }
        cancelSwitch()
        // The user content controller retains its message handlers. Break
        // those links without sending any stop request to the conversation.
        for view in pages.values {
            view.configuration.userContentController.removeAllScriptMessageHandlers()
            view.navigationDelegate = nil
            view.uiDelegate = nil
            view.stopLoading()
            view.removeFromSuperview()
        }
        pages.removeAll()
        loginPopup = nil
        primary.children.removeAll { $0 === self }
    }

    private func connect() {
        Task {
            let ready = try? await LocalServices().ensure()
            if ready == true {
                show(.workspace)
            } else {
                let alert = NSAlert()
                alert.messageText = "本机 Mio 服务尚未就绪"
                alert.addButton(withTitle: "重试")
                alert.addButton(withTitle: "取消")
                if await alert.beginSheetModal(for: window) == .alertFirstButtonReturn { connect() }
                else { NSApp.terminate(nil) }
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { window.makeKeyAndOrderFront(nil) }
        return true
    }

    // AppKit asks synchronously. Keep just the latest sanitized inbox, never
    // a second WebView or an independent timer to discover pending requests.
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        guard !dockInbox.isEmpty else { return nil }
        let menu = NSMenu()
        let heading = menu.addItem(withTitle: "等你处理 · \(dockInbox.count)", action: nil, keyEquivalent: "")
        heading.isEnabled = false
        for row in dockInbox {
            guard let id = row["id"] as? String, Page.conversation(id) != nil,
                  let title = row["title"] as? String, title.count <= 80 else { continue }
            let item = menu.addItem(withTitle: title, action: #selector(openInboxItem(_:)), keyEquivalent: "")
            let icon = switch row["kind"] as? String {
            case "return": "arrowshape.turn.up.left"
            case "task": "person.2"
            case "verify": "exclamationmark.circle"
            default: "bell"
            }
            item.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
            item.target = self
            // Selection must still identify this request if a new one arrived
            // while the menu was open.
            item.representedObject = row
        }
        return menu
    }

    @objc private func openInboxItem(_ sender: NSMenuItem) {
        guard let item = sender.representedObject as? [String: Any], let id = item["id"] as? String else { return }
        revealNotification(id, event: item["event"] as? [String: String] ?? [:])
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let child = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = child
            return child
        }
        let app = menu("Mio")
        app.addItem(withTitle: "关于 Mio", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 Mio", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 Mio", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let file = menu("文件")
        file.addItem(withTitle: "打开预览…", action: #selector(openFiles), keyEquivalent: "o").target = self

        // Let the first responder handle editing. In particular Cmd-V is a
        // native paste into xterm, and Ctrl-C stays available to the CLI.
        let edit = menu("编辑")
        for (title, action, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"),
                                     ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
                                     ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let go = menu("前往")
        go.addItem(withTitle: "工作台", action: #selector(workspace), keyEquivalent: "1").target = self
        go.addItem(withTitle: "账号与连接", action: #selector(gateway), keyEquivalent: "2").target = self
        go.addItem(.separator())
        go.addItem(withTitle: "后退", action: #selector(back), keyEquivalent: "[").target = self
        go.addItem(withTitle: "前进", action: #selector(forward), keyEquivalent: "]").target = self
        go.addItem(withTitle: "重新载入", action: #selector(reload), keyEquivalent: "r").target = self
        let windows = menu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows
    }

    @objc private func openFiles() { front.pickFiles() }

    private func pickFiles() {
        guard current == .workspace, let view = pages[.workspace], !view.isLoading,
              let url = view.url, Page.local(url) == .workspace, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "打开预览"
        panel.prompt = "预览"
        panel.allowsMultipleSelection = true
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let self, self.current == .workspace,
                  let url = view.url, Page.local(url) == .workspace, view === self.pages[.workspace] else { return }
            view.callAsyncJavaScript("window.MioPreview.openLocal(paths)",
                                     arguments: ["paths": panel.urls.map(\.path)], in: nil, in: .page, completionHandler: nil)
        }
    }

    @objc private func workspace() { if !front.pages.isEmpty { front.show(.workspace) } }
    @objc private func gateway() { if !front.pages.isEmpty { front.show(.gateway) } }
    @objc private func back() { front.move(-1) }
    @objc private func forward() { front.move(1) }
    @objc private func reload() { front.reloadPage() }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(openFiles) {
            return front.current == .workspace && front.pages[.workspace]?.isLoading == false
        }
        if item.action == #selector(back) { return front.canGoBack }
        if item.action == #selector(forward) { return front.canGoForward }
        return true
    }

    private func reloadPage() {
        guard let view = pages[current], !view.isHidden else { return }
        cancelSwitch()
        view.load(URLRequest(url: view.url ?? current.home, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func desktopConfiguration(for page: Page) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        let controller = config.userContentController
        controller.add(self, name: "mioNavigation")
        if page == .workspace {
            controller.add(self, name: "mioNotify")
            if primary == nil { controller.add(self, name: "mioInbox") }
            controller.add(self, name: "mioChooseFiles")
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "mioOpenWindow")
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "mioShare")
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "mioOpenFile")
            #if canImport(Translation) && compiler(>=6.2)
            if #available(macOS 26.0, *) {
                controller.addScriptMessageHandler(self, contentWorld: .page, name: "mioTranslateSummary")
            }
            #endif
            ConversationMenu.install(on: controller) { [weak self] web in
                web === self?.pages[.workspace] && self?.current == .workspace
            }
        }
        // Isolated from page scripts, including terminal output and previews.
        controller.add(self, contentWorld: .defaultClient, name: "moveWindow")
        let source = """
        document.documentElement.setAttribute('data-mio-mac', '');
        \(primary == nil ? "" : "document.documentElement.setAttribute('data-mio-child', '');")
        document.addEventListener('mousedown', e => {
          if (!e.isTrusted || e.button !== 0 || e.clientY > 52 || e.ctrlKey) return;
          if (e.target.closest('button,a,input,textarea,select,summary,label,dialog,[role=button],[role=separator],[contenteditable]')) return;
          if (!e.target.closest('.brand,.detail-header,.mb-head,main .content')) return;
          e.preventDefault();
          window.webkit.messageHandlers.moveWindow.postMessage([e.clientX, e.clientY]);
        }, true);
        """
        controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true, in: .defaultClient))
        return config
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let web = message.mioWorkspace, web === pages[.workspace], current == .workspace,
              window.isKeyWindow, let data = message.body as? [String: Any] else {
            replyHandler(nil, "请在当前工作台窗口中操作。")
            return
        }
        #if canImport(Translation) && compiler(>=6.2)
        if #available(macOS 26.0, *), message.name == "mioTranslateSummary" {
            guard let text = data["text"] as? String, !text.isEmpty, text.utf16.count <= 24000 else {
                replyHandler(nil, "摘要过长，已保留原文")
                return
            }
            SummaryTranslator.translate(text, reply: replyHandler)
            return
        }
        #endif
        if message.name == "mioOpenWindow", let id = data["id"] as? String, let url = Page.conversation(id) {
            openWindow(url)
        } else if message.name == "mioOpenFile" {
            guard let file = localDocument(data) else {
                replyHandler(nil, "原件已移走，或系统不支持直接打开这种文件。")
                return
            }
            if data["reveal"] as? Bool == true {
                NSWorkspace.shared.activateFileViewerSelecting([file])
            } else if !NSWorkspace.shared.open(file) {
                replyHandler(nil, "无法打开原件，请检查文件位置或下载后打开。")
                return
            }
        } else if message.name == "mioShare", let text = data["text"] as? String, !text.isEmpty {
            var point = NSPoint(x: web.bounds.midX, y: web.bounds.midY)
            if let x = data["x"] as? CGFloat, let y = data["y"] as? CGFloat, x.isFinite, y.isFinite {
                let anchor = web.mioPoint(x: x, y: y)
                if web.bounds.contains(anchor) { point = anchor }
            }
            // Use the same redacted Markdown as export. No destination, file
            // access or URL is supplied by the page.
            sharePicker?.close()
            let picker = NSSharingServicePicker(items: [text as NSString])
            sharePicker = picker
            picker.delegate = self
            picker.show(relativeTo: NSRect(origin: point, size: NSSize(width: 1, height: 1)),
                        of: web, preferredEdge: .maxX)
        } else {
            replyHandler(nil, "对话标识无效或没有可分享的正文。")
            return
        }
        replyHandler(true, nil)
    }

    private func localDocument(_ data: [String: Any]) -> URL? {
        guard let host = data["hostId"] as? String, host == "mac" || host == "mac-legacy",
              let path = data["path"] as? String, !path.contains("\0") else { return nil }
        let cwd = data["cwd"] as? String ?? ""
        let expanded = (path as NSString).expandingTildeInPath
        guard expanded.hasPrefix("/") || cwd.hasPrefix("/") else { return nil }
        let base = URL(fileURLWithPath: cwd, isDirectory: true)
        let url = URL(fileURLWithPath: expanded, relativeTo: base).standardizedFileURL.resolvingSymlinksInPath()
        // Never send executables, packages, URLs or scripts to Launch Services.
        let types: Set<String> = [
            "doc", "docx", "pdf", "pages", "xls", "xlsx", "numbers", "ppt", "pptx", "key",
            "odt", "ods", "odp", "epub", "rtf", "txt", "md", "markdown", "csv", "tsv",
            "jpg", "jpeg", "png", "gif", "heic", "bmp", "webp", "tiff", "tif", "avif",
            "wav", "mp3", "m4a", "flac", "mp4", "mov", "m4v", "mkv", "webm"
        ]
        guard (data["reveal"] as? Bool == true || types.contains(url.pathExtension.lowercased())),
              (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { return nil }
        return url
    }

    nonisolated func sharingServicePicker(_ picker: NSSharingServicePicker, didChoose service: NSSharingService?) {
        let id = ObjectIdentifier(picker)
        Task { @MainActor in
            if let current = sharePicker, ObjectIdentifier(current) == id { sharePicker = nil }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let view = message.webView,
              let url = view.url, let source = Page.local(url), view === pages[source] else { return }
        if message.name == "mioInbox", source == .workspace, primary == nil {
            dockInbox = message.body as? [[String: Any]] ?? []
            return
        }
        if message.name == "mioChooseFiles", source == .workspace, window.isKeyWindow {
            pickFiles()
            return
        }
        if message.name == "mioNotify" {
            // The workspace keeps receiving replies while the account page is open.
            guard primary == nil, source == .workspace, let data = message.body as? [String: Any],
                  let id = data["id"] as? String, !id.isEmpty, id.count <= 512,
                  let title = data["title"] as? String, title.count <= 80,
                  let body = data["body"] as? String, body.count <= 120,
                  let viewing = data["viewing"] as? Bool else { return }
            if viewing && current == .workspace && NSApp.isActive && window.isKeyWindow &&
                window.occlusionState.contains(.visible) { return }
            let event = data["event"] as? [String: String] ?? [:]
            deliver(id, title: title, body: body, event: event)
            return
        }
        if message.name == "mioNavigation" {
            guard let action = message.body as? [String: Int] else { return }
            if let slot = action["visit"], slot > 0 {
                lastSlot[source] = slot
                if source == current && !view.isHidden && navigating == nil { remember(slot) }
            } else if source == current, let step = action["step"], step == -1 || step == 1 {
                move(step)
            }
            return
        }
        guard source == current, let point = message.body as? [CGFloat], point.count == 2 else { return }
        window.dragHeader(at: NSPoint(x: point[0], y: point[1]))
    }

    private func deliver(_ id: String, title: String, body: String, event: [String: String]) {
        Task {
            // The primary page receives every event. A focused secondary
            // window can be reading the same reply already.
            if NSApp.isActive, let other = NSApp.keyWindow?.delegate as? Mio, other !== self,
               other.window.occlusionState.contains(.visible),
               other.current == .workspace, let web = other.pages[.workspace], !web.isHidden,
               let visible = try? await web.callAsyncJavaScript("return window.MioNotify?.viewing(id)",
                    arguments: ["id": id], in: nil, contentWorld: .page) as? Bool, visible { return }
            let center = UNUserNotificationCenter.current()
            do {
                switch await center.notificationSettings().authorizationStatus {
                case .notDetermined:
                    let request = authorization ?? Task { try await center.requestAuthorization(options: [.alert]) }
                    authorization = request
                    defer { authorization = nil }
                    guard try await request.value else { return }
                case .authorized, .provisional: break
                default: return
                }
                let content = UNMutableNotificationContent()
                content.title = title
                content.body = body
                content.userInfo = ["dialog": id, "event": event]
                try await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
            } catch {
                NSLog("Mio notification failed: %@", error.localizedDescription)
            }
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let id = response.notification.request.content.userInfo["dialog"] as? String else { return }
        let event = response.notification.request.content.userInfo["event"] as? [String: String] ?? [:]
        await revealNotification(id, event: event)
    }

    private func revealNotification(_ id: String, event: [String: String] = [:]) {
        notificationTarget = (id, event)
        // On a cold launch, connect() creates the workspace and didFinish
        // hands the target to the page once its scripts have loaded.
        guard let view = pages[.workspace] else { return }
        show(.workspace)
        if NSApp.isHidden { NSApp.unhide(nil) }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        if !view.isLoading { openNotification() }
    }

    private func openNotification() {
        guard let target = notificationTarget, let view = pages[.workspace],
              let url = view.url, Page.local(url) == .workspace else { return }
        notificationTarget = nil
        view.callAsyncJavaScript("return await window.MioNotify.open(id, event)",
                                 arguments: ["id": target.id, "event": target.event],
                                 in: nil, in: .page, completionHandler: nil)
    }

    private var canGoBack: Bool { navigating == nil && (cursor > 0 || opening != nil && cursor >= 0) }
    private var canGoForward: Bool { navigating == nil && opening == nil && cursor + 1 < trail.count }

    private func remember(_ slot: Int?) {
        // A page is a destination even before its first data-dependent route
        // exists. Fill that visit in place when the document publishes a slot.
        let entry = Visit(page: current, slot: slot)
        if cursor >= 0 && trail[cursor].page == current && trail[cursor].slot == nil {
            trail[cursor] = entry
        } else if cursor < 0 || trail[cursor] != entry {
            trail.removeSubrange((cursor + 1)...)
            trail.append(entry)
            if trail.count > 128 { trail.removeFirst() }
            cursor = trail.count - 1
        }
        updateNavigation()
    }

    private func updateNavigation() {
        pages[current]?.callAsyncJavaScript("window.MioNavigation?.update(back, forward)",
            arguments: ["back": canGoBack, "forward": canGoForward],
            in: nil, in: .page, completionHandler: nil)
    }

    private func move(_ step: Int) {
        guard navigating == nil else { return }
        if opening != nil {
            if step < 0 && cursor >= 0 { cancelSwitch() }
            return
        }
        let target = cursor + step
        guard trail.indices.contains(target), let view = pages[trail[target].page] else {
            updateNavigation()
            return
        }
        let entry = trail[target]
        // Both documents stay mounted. Returning to the route already shown
        // there needs no WebKit round trip or focus change in the old page.
        guard let slot = entry.slot, slot != lastSlot[entry.page] else {
            cursor = target
            activate(entry.page, restoring: true)
            return
        }
        let request = UUID()
        navigating = request
        updateNavigation()
        view.callAsyncJavaScript("return await window.MioNavigation.restore(slot)",
                                 arguments: ["slot": slot], in: nil, in: .page) { result in
            // Only the page can confirm that a route is gone. A document
            // being replaced may just be unavailable for JavaScript.
            guard case .success(let value) = result, let restored = value as? Bool else {
                if self.navigating == request { self.cancelSwitch() }
                return
            }
            // A superseded restore can still change the hidden document.
            // Keep its real slot, but never bring that window back to the front.
            if restored { self.lastSlot[entry.page] = slot }
            guard self.navigating == request else { return }
            self.navigating = nil
            if restored {
                self.cursor = target
                self.activate(entry.page, restoring: true)
            } else {
                // A session or pane can disappear while the other page is visible.
                self.trail.remove(at: target)
                if step < 0 { self.cursor -= 1 }
                self.move(step)
            }
        }
    }

    private func updateTitlebar() {
        let visible = !window.styleMask.contains(.fullScreen)
        for view in pages.values {
            view.callAsyncJavaScript("document.documentElement.toggleAttribute('data-mio-mac', visible)",
                                     arguments: ["visible": visible], in: nil, in: .defaultClient, completionHandler: nil)
        }
    }

    // An empty unified toolbar still draws an opaque strip in full screen,
    // even when AppKit auto-hides it. Only windowed mode needs its spacing.
    func windowWillEnterFullScreen(_ notification: Notification) { window.toolbar = nil }
    func windowDidFailToEnterFullScreen(_ window: NSWindow) { window.toolbar = windowedToolbar }
    func windowDidEnterFullScreen(_ notification: Notification) { updateTitlebar() }
    func windowDidExitFullScreen(_ notification: Notification) {
        window.toolbar = windowedToolbar
        updateTitlebar()
    }
    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        guard let page = pages.first(where: { $0.value === view })?.key,
              lastSlot.removeValue(forKey: page) != nil else { return }
        // Reload replaces only this document's route table.
        navigating = nil
        for i in trail.indices.reversed() {
            if i == cursor {
                if trail[i].page == page { trail[i] = Visit(page: page, slot: nil) }
            } else if trail[i].page == page || (i + 1 < trail.count && trail[i] == trail[i + 1]) {
                trail.remove(at: i)
                if i < cursor { cursor -= 1 }
            }
        }
        updateNavigation()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let page = pages.first(where: { $0.value === webView })?.key else { return }
        updateTitlebar()
        webView.underPageBackgroundColor = nil
        if firstLoads.removeValue(forKey: page) != nil && opening == page { activate(page) }
        else if page == current { updateNavigation() }
        if page == .workspace { openNotification() }
    }

    private func cancelSwitch() {
        guard opening != nil || navigating != nil else { return }
        navigating = nil
        opening = nil
        if progress.superview != nil {
            progress.unbind(.value)
            progress.removeFromSuperview()
        }
        updateNavigation()
    }

    private func show(_ page: Page, destination: URL? = nil) {
        let content = window.contentView!
        cancelSwitch()
        if pages[page] == nil {
            let view = WKWebView(frame: content.bounds, configuration: desktopConfiguration(for: page))
            view.isHidden = true
            view.underPageBackgroundColor = pages[current]?.themeColor ?? .windowBackgroundColor
            view.autoresizingMask = [.width, .height]
            view.navigationDelegate = self
            view.uiDelegate = self
            content.addSubview(view)
            pages[page] = view
            let url = destination ?? page.start
            firstLoads[page] = url
            view.load(URLRequest(url: url))
        }
        guard let view = pages[page] else { return }
        if let url = firstLoads[page] {
            // Leave the current page interactive until the new document has
            // loaded. A later selection supersedes this one without reloading.
            opening = page
            if let destination, destination != url {
                firstLoads[page] = destination
                view.load(URLRequest(url: destination))
            }
            if cursor >= 0 {
                progress.frame = NSRect(x: 0, y: content.bounds.height - 4, width: content.bounds.width, height: 4)
                progress.autoresizingMask = [.width, .minYMargin]
                progress.isIndeterminate = false
                progress.maxValue = 1
                progress.setAccessibilityLabel("正在打开" + page.title)
                progress.bind(.value, to: view, withKeyPath: #keyPath(WKWebView.estimatedProgress))
                content.addSubview(progress)
                updateNavigation()
            }
            return
        }
        if let hash = destination?.fragment, hash != view.url?.fragment {
            view.callAsyncJavaScript("location.hash = hash", arguments: ["hash": hash],
                                     in: nil, in: .page, completionHandler: nil)
            activate(page, changing: true)
        } else { activate(page) }
    }

    private func activate(_ page: Page, restoring: Bool = false, changing: Bool = false) {
        guard let view = pages[page] else { return }
        cancelSwitch()
        if current != page || view.isHidden {
            connecting.removeFromSuperview()
            view.isHidden = false
            if current != page { pages[current]?.isHidden = true }
            current = page
            window.title = page.title
            window.makeFirstResponder(view)
            if !restoring { return remember(changing ? nil : lastSlot[page]) }
        }
        updateNavigation()
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.absoluteString == "about:blank" { return .allow }
        // Static file previews stay inside the workspace's sandboxed iframe.
        if view === pages[.workspace], action.targetFrame?.isMainFrame == false {
            let target = url.absoluteString
            return target == "about:srcdoc" || target.hasPrefix("about:srcdoc#") ? .allow : .cancel
        }
        if view === loginPopup {
            if url.scheme == "https" { NSWorkspace.shared.open(url) }
            loginPopup = nil
            return .cancel
        }
        if action.shouldPerformDownload && (Page.local(url) != nil || url.scheme == "blob") { return .download }
        if let page = Page.local(url) {
            guard url.path == "/" else { return .cancel }
            if pages[page] === view && action.targetFrame != nil { return .allow }
            guard view === pages[current] else { return .cancel }
            show(page, destination: url)
        } else if url.scheme == "https" || url.scheme == "http" {
            if action.navigationType == .linkActivated || action.targetFrame == nil {
                NSWorkspace.shared.open(url)
            }
        } else if view === pages[.gateway], url.scheme == "ccswitch", url.host == "v1", url.path == "/import" {
            NSWorkspace.shared.open(url)
        } else if view === pages[.workspace], url.scheme == "codex", url.host == "threads",
                  UUID(uuidString: url.lastPathComponent) != nil {
            NSWorkspace.shared.open(url)
        }
        return .cancel
    }

    // The gateway first opens a blank tab during the login click, then
    // supplies the authorization URL. Hand it to the browser without loading it.
    func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard view === pages[.gateway], action.request.url?.absoluteString == "about:blank" else { return nil }
        let popup = WKWebView(frame: .zero, configuration: configuration)
        popup.navigationDelegate = self
        loginPopup = popup
        return popup
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        loadFailed(view, error)
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(view, error)
    }

    private func loadFailed(_ view: WKWebView, _ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled,
              let page = pages.first(where: { $0.value === view })?.key else { return }
        let initial = firstLoads.removeValue(forKey: page)
        if initial != nil {
            pages.removeValue(forKey: page)
            view.removeFromSuperview()
            guard opening == page else { return }
            cancelSwitch()
        } else if page != current { return }
        let alert = NSAlert()
        alert.messageText = "未能连接\(page.title)"
        alert.informativeText = "请确认本机 Mio 服务已启动，再尝试连接。"
        alert.addButton(withTitle: "重试")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { result in
            if result == .alertFirstButtonReturn {
                if let initial { self.show(page, destination: initial) }
                else { self.reloadPage() }
            } else if self.cursor < 0 {
                if page == .gateway { self.show(.workspace) }
                else if self.primary != nil { self.window.close() }
                else { NSApp.terminate(nil) }
            }
        }
    }

    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "确认")
        alert.addButton(withTitle: "取消")
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }

    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        let panel = NSSavePanel()
        panel.delegate = self
        panel.nameFieldStringValue = suggestedFilename
        return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
    }

    // WKDownload requires a new file. Keep the save sheet open on a collision.
    func panel(_ sender: Any, validate url: URL) throws {
        if FileManager.default.fileExists(atPath: url.path) {
            throw CocoaError(.fileWriteFileExists, userInfo: [NSLocalizedDescriptionKey: "已有同名文件，请换一个名称后再保存。"])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        NSAlert(error: error).beginSheetModal(for: window)
    }
}
