import AppKit
import UserNotifications
import WebKit

// Both views use WebKit's persistent store. Theme cookies span the ports,
// while each page keeps its own session storage and live connections.
enum Page: Int {
    case workspace = 19421
    case gateway = 19420

    var home: URL {
        URL(string: "http://127.0.0.1:\(rawValue)/")!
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
final class Mio: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, NSMenuItemValidation, UNUserNotificationCenterDelegate {
    private let window = MioWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840),
                                   styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                                   backing: .buffered, defer: true)
    private let windowedToolbar = NSToolbar()
    private var pages: [Page: WKWebView] = [:]
    private var current = Page.workspace
    private struct Visit: Equatable {
        let page: Page
        let slot: Int
    }
    private var trail = [Visit]()
    private var cursor = -1
    private var navigating = false
    private var loginPopup: WKWebView?
    private var notificationTarget: String?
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
        window.delegate = self
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        // AppKit positions its own traffic lights on the 52 pt header baseline.
        window.toolbarStyle = .unified
        window.toolbar = windowedToolbar
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 920, height: 540)
        window.center()
        window.setFrameAutosaveName("Mio")
        window.title = "Mio"
        connecting.sizeToFit()
        connecting.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        let bounds = window.contentView!.bounds
        connecting.setFrameOrigin(NSPoint(x: bounds.midX - connecting.frame.midX, y: bounds.midY - connecting.frame.midY))
        window.contentView!.addSubview(connecting)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        connect()
    }

    private func connect() {
        Task {
            let ready = try? await LocalServices().ensure()
            if ready == true {
                connecting.removeFromSuperview()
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

    @objc private func workspace() { if !pages.isEmpty { show(.workspace) } }
    @objc private func gateway() {
        if !pages.isEmpty { show(.gateway, destination: URL(string: "#pool", relativeTo: Page.gateway.home)?.absoluteURL) }
    }
    @objc private func back() { move(-1) }
    @objc private func forward() { move(1) }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(back) { return !navigating && cursor > 0 }
        if item.action == #selector(forward) { return !navigating && cursor + 1 < trail.count }
        return true
    }

    @objc private func reload() {
        guard let view = pages[current] else { return }
        // Slot numbers only live as long as the document that issued them.
        trail.removeAll()
        cursor = -1
        view.load(URLRequest(url: view.url ?? current.home, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    private func desktopConfiguration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        let controller = config.userContentController
        controller.add(self, name: "mioNavigation")
        controller.add(self, name: "mioNotify")
        // Isolated from page scripts, including terminal output and previews.
        controller.add(self, contentWorld: .defaultClient, name: "moveWindow")
        let source = """
        document.documentElement.setAttribute('data-mio-mac', '');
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

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // The workspace keeps receiving replies while the account page is open.
        let source: Page = message.name == "mioNotify" ? .workspace : current
        guard message.frameInfo.isMainFrame, message.webView === pages[source],
              let url = message.webView?.url, Page.local(url) == source else { return }
        if message.name == "mioNotify" {
            guard let data = message.body as? [String: Any],
                  let id = data["id"] as? String, !id.isEmpty, id.count <= 512,
                  let title = data["title"] as? String, title.count <= 80,
                  let body = data["body"] as? String, body.count <= 120,
                  let viewing = data["viewing"] as? Bool else { return }
            if viewing && current == .workspace && NSApp.isActive && window.isKeyWindow &&
                window.occlusionState.contains(.visible) { return }
            deliver(id, title: title, body: body)
            return
        }
        if message.name == "mioNavigation" {
            guard !navigating, let action = message.body as? [String: Int] else { return }
            if let slot = action["visit"], slot > 0 {
                let entry = Visit(page: current, slot: slot)
                if cursor < 0 || trail[cursor] != entry {
                    trail.removeSubrange((cursor + 1)...)
                    trail.append(entry)
                    if trail.count > 128 { trail.removeFirst() }
                    cursor = trail.count - 1
                }
                updateNavigation()
            } else if let step = action["step"], step == -1 || step == 1 {
                move(step)
            }
            return
        }
        guard let point = message.body as? [CGFloat], point.count == 2 else { return }
        window.dragHeader(at: NSPoint(x: point[0], y: point[1]))
    }

    private func deliver(_ id: String, title: String, body: String) {
        Task {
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
                content.userInfo = ["dialog": id]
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
        await revealNotification(id)
    }

    private func revealNotification(_ id: String) {
        notificationTarget = id
        // On a cold launch, connect() creates the workspace and didFinish
        // hands the target to the page once its scripts have loaded.
        guard let view = pages[.workspace] else { return }
        if current != .workspace { show(.workspace) }
        if NSApp.isHidden { NSApp.unhide(nil) }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        if !view.isLoading { openNotification() }
    }

    private func openNotification() {
        guard let id = notificationTarget, let view = pages[.workspace],
              let url = view.url, Page.local(url) == .workspace else { return }
        notificationTarget = nil
        view.callAsyncJavaScript("return await window.MioNotify.open(id)", arguments: ["id": id],
                                 in: nil, in: .page, completionHandler: nil)
    }

    private func updateNavigation() {
        pages[current]?.callAsyncJavaScript("window.MioNavigation?.update(back, forward)",
            arguments: ["back": !navigating && cursor > 0, "forward": !navigating && cursor + 1 < trail.count],
            in: nil, in: .page, completionHandler: nil)
    }

    private func move(_ step: Int) {
        guard !navigating else { return }
        let target = cursor + step
        guard trail.indices.contains(target), let view = pages[trail[target].page] else {
            updateNavigation()
            return
        }
        navigating = true
        updateNavigation()
        let entry = trail[target]
        view.callAsyncJavaScript("return await window.MioNavigation.restore(slot)",
                                 arguments: ["slot": entry.slot], in: nil, in: .page) { result in
            self.navigating = false
            guard self.trail.indices.contains(target) else { return }
            if case .success(let ok) = result, ok as? Bool == true {
                self.cursor = target
                if self.current != entry.page { self.show(entry.page, restoring: true) }
                self.updateNavigation()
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
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        updateTitlebar()
        if webView === pages[.workspace] { openNotification() }
    }

    private func show(_ page: Page, destination: URL? = nil, restoring: Bool = false) {
        let content = window.contentView!
        if pages[page] == nil {
            let view = WKWebView(frame: content.bounds, configuration: desktopConfiguration())
            view.autoresizingMask = [.width, .height]
            view.navigationDelegate = self
            view.uiDelegate = self
            content.addSubview(view)
            pages[page] = view
            view.load(URLRequest(url: destination ?? page.home))
        } else if !restoring {
            // Returning from the gateway must not reload terminals or drafts.
            pages[page]?.callAsyncJavaScript("""
                if (hash && location.hash !== '#' + hash) location.hash = hash;
                else window.MioNavigation?.resume()
                """, arguments: ["hash": destination?.fragment ?? ""], in: nil, in: .page, completionHandler: nil)
        }
        current = page
        for (key, view) in pages { view.isHidden = key != page }
        window.title = page == .workspace ? "Mio" : "Mio · 账号与连接"
        window.makeFirstResponder(pages[page])
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.absoluteString == "about:blank" { return .allow }
        if view === loginPopup {
            if url.scheme == "https" { NSWorkspace.shared.open(url) }
            loginPopup = nil
            return .cancel
        }
        if action.shouldPerformDownload && (Page.local(url) != nil || url.scheme == "blob") { return .download }
        if let page = Page.local(url) {
            guard url.path == "/" else { return .cancel }
            if pages[page] === view && action.targetFrame != nil { return .allow }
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
        guard view === pages[current], (error as NSError).code != NSURLErrorCancelled else { return }
        let alert = NSAlert()
        alert.messageText = "未能连接\(window.title)"
        alert.informativeText = "请确认本机 Mio 服务已启动，再尝试连接。"
        alert.addButton(withTitle: "重试")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { result in
            if result == .alertFirstButtonReturn { self.reload() }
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
        panel.nameFieldStringValue = suggestedFilename
        return await panel.beginSheetModal(for: window) == .OK ? panel.url : nil
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        NSAlert(error: error).beginSheetModal(for: window)
    }
}
