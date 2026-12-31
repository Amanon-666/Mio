import AppKit
import UniformTypeIdentifiers
import WebKit

// The page someone is building, beside the conversation about it. It is a view
// of its own above the workspace: a frame would lose its sign-in, and many
// development servers refuse to be framed. The workspace says where it goes and
// hears what it shows. The page itself has no way to reach the workspace.
@MainActor
final class WebPreview: NSObject, WKScriptMessageHandlerWithReply, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    // Signed-in development accounts stay apart from the workspace's own store.
    private static let store = WKWebsiteDataStore(forIdentifier: UUID(uuidString: "6D7C1B0E-5C1F-4E0B-9B57-3B6E0C9A7F21")!)
    private let isWorkspace: (WKWebView) -> Bool
    private weak var host: WKWebView?
    private var view: WKWebView?
    private var watching = [NSKeyValueObservation]()
    private var failure: String?
    // What the page printed as an error since it was loaded, the same one once.
    private var errors = [(text: String, count: Int)]()
    private var reporting = false

    private init(isWorkspace: @escaping (WKWebView) -> Bool) {
        self.isWorkspace = isWorkspace
    }

    static func install(on controller: WKUserContentController, isWorkspace: @escaping (WKWebView) -> Bool) -> WebPreview {
        let preview = WebPreview(isWorkspace: isWorkspace)
        controller.addScriptMessageHandler(preview, contentWorld: .page, name: "mioWeb")
        return preview
    }

    // ⌘R belongs to the page that has the keyboard.
    func reloadIfFocused() -> Bool {
        guard let view, !view.isHidden, let at = view.window?.firstResponder as? NSView, at.isDescendant(of: view) else { return false }
        view.reloadFromOrigin()
        return true
    }

    // The workspace is about to load again or give way to another page.
    func hide() { view?.isHidden = true }

    func close() {
        watching.removeAll()
        view?.stopLoading()
        view?.navigationDelegate = nil
        view?.uiDelegate = nil
        view?.configuration.userContentController.removeAllScriptMessageHandlers()
        view?.removeFromSuperview()
        view = nil
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let web = message.mioWorkspace, isWorkspace(web), let body = message.body as? [String: Any],
              let op = body["op"] as? String else { return replyHandler(nil, "请在当前工作台窗口中操作") }
        host = web
        switch op {
        case "go":
            guard let text = body["url"] as? String, let url = URL(string: text), Self.opens(url) else {
                return replyHandler(nil, "这个地址打不开")
            }
            failure = nil
            page(over: web).load(URLRequest(url: url))
        case "place":
            guard let view, let x = body["x"] as? CGFloat, let y = body["y"] as? CGFloat,
                  let width = body["width"] as? CGFloat, let height = body["height"] as? CGFloat,
                  [x, y, width, height].allSatisfy(\.isFinite), width > 0, height > 0 else { break }
            let a = web.mioPoint(x: x, y: y), b = web.mioPoint(x: x + width, y: y + height)
            let box = NSRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(b.x - a.x), height: abs(b.y - a.y))
            view.frame = web.convert(box, to: web.superview)
            view.isHidden = failure != nil
        case "hide":
            guard let view, !view.isHidden else { break }
            if let at = view.window?.firstResponder as? NSView, at.isDescendant(of: view) { view.window?.makeFirstResponder(web) }
            view.isHidden = true
        case "still":
            // What the workspace draws in its place while a menu lies over it.
            guard let view, !view.isHidden else { break }
            view.takeSnapshot(with: nil) { image, _ in replyHandler(image.flatMap { Self.encode($0, .jpeg) }, nil) }
            return
        case "back": view?.goBack()
        case "forward": view?.goForward()
        case "reload":
            failure = nil
            if view?.url == nil, let text = body["url"] as? String, let url = URL(string: text), Self.opens(url) {
                page(over: web).load(URLRequest(url: url))
            } else { view?.reloadFromOrigin() }
        case "stop": view?.stopLoading()
        case "close": close()
        case "pick":
            guard let view, !view.isHidden else { return replyHandler(nil, "先打开一个网页") }
            Task { replyHandler(await pick(in: view, saving: body["file"] as? Bool == true), nil) }
            return
        case "cancel":
            view?.callAsyncJavaScript("window.__mioPick?.()", arguments: [:], in: nil, in: .page, completionHandler: nil)
        default: return replyHandler(nil, "不支持的操作")
        }
        replyHandler(true, nil)
    }

    // Any page on the web, except the two that make up Mio itself.
    private static func opens(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host?.isEmpty == false else { return false }
        let loopback = ["127.0.0.1", "localhost", "[::1]", "::1", "0.0.0.0"].contains(url.host!.lowercased())
        return !(loopback && url.port.flatMap(Page.init(rawValue:)) != nil)
    }

    private func page(over web: WKWebView) -> WKWebView {
        if let view { return view }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = Self.store
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        // Sites that read the browser's name expect one they know.
        config.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15"
        config.userContentController.add(self, name: "mioError")
        config.userContentController.addUserScript(WKUserScript(source: Self.listener, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let next = WKWebView(frame: .zero, configuration: config)
        next.isInspectable = true
        next.allowsBackForwardNavigationGestures = true
        next.navigationDelegate = self
        next.uiDelegate = self
        next.isHidden = true
        next.setAccessibilityLabel("网页预览")
        web.superview?.addSubview(next, positioned: .above, relativeTo: web)
        watching = [
            next.observe(\.url) { [weak self] _, _ in MainActor.assumeIsolated { self?.report() } },
            next.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.report() } },
            next.observe(\.isLoading) { [weak self] _, _ in MainActor.assumeIsolated { self?.report() } },
            next.observe(\.canGoBack) { [weak self] _, _ in MainActor.assumeIsolated { self?.report() } },
            next.observe(\.canGoForward) { [weak self] _, _ in MainActor.assumeIsolated { self?.report() } },
        ]
        view = next
        return next
    }

    // Several of these change together when a page opens. Tell of them once.
    private func report() {
        guard !reporting else { return }
        reporting = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.reporting = false
            guard let view = self.view, let host = self.host else { return }
            host.callAsyncJavaScript("window.MioWeb?.update(state)", arguments: ["state": [
                "url": view.url?.absoluteString ?? "", "title": view.title ?? "", "loading": view.isLoading,
                "back": view.canGoBack, "forward": view.canGoForward, "failure": self.failure ?? "",
                "errors": self.errors.map { ["text": $0.text, "count": $0.count] },
            ]], in: nil, in: .page, completionHandler: nil)
        }
    }

    // The page can only say that something went wrong, in words.
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "mioError", message.webView === view, message.frameInfo.isMainFrame,
              let words = message.body as? String else { return }
        let text = String(words.prefix(2000))
        if let at = errors.firstIndex(where: { $0.text == text }) { errors[at].count += 1 }
        else { errors = errors.suffix(29) + [(text, 1)] }
        report()
    }

    // Errors, failed requests and files that did not load, as the console has them.
    private static let listener = #"""
    (() => {
      const tell = window.webkit.messageHandlers.mioError;
      let left = 200;
      const say = text => { if (left-- > 0) tell.postMessage(String(text).slice(0, 2000)); };
      const words = x => {
        if (x instanceof Error) return x.stack?.includes(x.message) ? x.stack : x.name + ': ' + x.message + (x.stack ? '\n' + x.stack : '');
        if (typeof x === 'object' && x) try { return JSON.stringify(x); } catch {}
        return String(x);
      };
      const log = console.error;
      console.error = function (...all) {
        try {
          // The first may be a pattern for the ones after it.
          const [first, ...rest] = all;
          const filled = typeof first === 'string' ? first.replace(/%[sdifoOc]/g, m => rest.length ? m === '%c' ? (rest.shift(), '') : words(rest.shift()) : m) : words(first);
          say([filled, ...rest.map(words)].join(' '));
        } catch {}
        return log.apply(this, all);
      };
      addEventListener('error', e => {
        if (e.target !== window && e.target?.localName) return say('没有载入 ' + (e.target.currentSrc || e.target.src || e.target.href || e.target.localName));
        const place = e.filename ? '\n    at ' + e.filename + ':' + e.lineno + ':' + e.colno : '';
        say(e.error instanceof Error ? e.error.name + ': ' + e.error.message + '\n' + (e.error.stack || place) : e.message + place);
      }, true);
      addEventListener('unhandledrejection', e => say('Unhandled rejection: ' + (e.reason instanceof Error ? e.reason.name + ': ' + e.reason.message + '\n' + (e.reason.stack || '') : words(e.reason))));
      const ask = window.fetch;
      window.fetch = async function (...all) {
        const answer = await ask.apply(this, all);
        if (answer.status >= 400) say((all[1]?.method || all[0]?.method || 'GET').toUpperCase() + ' ' + answer.url + ' ' + answer.status);
        return answer;
      };
      const open = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.addEventListener('loadend', () => { if (this.status >= 400) say(String(method).toUpperCase() + ' ' + (this.responseURL || url) + ' ' + this.status); });
        return open.call(this, method, url, ...rest);
      };
    })();
    """#

    private enum Format { case jpeg, png }
    private static func encode(_ image: NSImage, _ format: Format) -> String? {
        bytes(image, format).map { "data:image/\(format == .png ? "png" : "jpeg");base64," + $0.base64EncodedString() }
    }

    private static func bytes(_ image: NSImage, _ format: Format) -> Data? {
        guard let data = image.tiffRepresentation.flatMap(NSBitmapImageRep.init(data:)) else { return nil }
        return format == .png ? data.representation(using: .png, properties: [:])
            : data.representation(using: .jpeg, properties: [.compressionFactor: 0.8])
    }

    // One click names an element, a drag names an area, Return takes all that
    // is on screen. Everything comes from the page, so the workspace treats it
    // as words to look over, never as instructions.
    // A terminal can only be given a path, so its picture is put in a file.
    private func pick(in view: WKWebView, saving: Bool) async -> [String: Any]? {
        view.window?.makeFirstResponder(view)
        let found = try? await view.callAsyncJavaScript(Self.picker, arguments: [:], in: nil, contentWorld: .page)
        if let host { view.window?.makeFirstResponder(host) }
        guard var picked = found as? [String: Any], let box = picked["box"] as? [String: Any],
              let x = box["x"] as? CGFloat, let y = box["y"] as? CGFloat,
              let width = box["width"] as? CGFloat, let height = box["height"] as? CGFloat else { return nil }
        let scale = view.pageZoom * view.magnification
        let area = NSRect(x: x * scale, y: y * scale, width: width * scale, height: height * scale)
            .insetBy(dx: -8, dy: -8).intersection(view.bounds)
        if area.width >= 1, area.height >= 1 {
            let config = WKSnapshotConfiguration()
            config.rect = area
            let image = try? await view.takeSnapshot(configuration: config)
            if saving { picked["path"] = image.flatMap(Self.save) } else { picked["image"] = image.flatMap { Self.encode($0, .png) } }
        }
        picked["url"] = view.url?.absoluteString ?? ""
        return picked
    }

    // The system clears this folder by itself.
    private static func save(_ image: NSImage) -> String? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Mio", isDirectory: true)
        let file = folder.appendingPathComponent("web-\(UUID().uuidString.prefix(8)).png")
        guard let data = bytes(image, .png), (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil,
              (try? data.write(to: file)) != nil else { return nil }
        return file.path
    }

    private static let picker = #"""
    window.__mioPick?.();
    return await new Promise(resolve => {
      const mark = document.createElement('div'), root = document.documentElement;
      mark.style.cssText = 'all:initial;position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;' +
        'border:2px solid #7b61d9;background:#7b61d924;border-radius:4px;display:none';
      const cursor = document.createElement('style');
      cursor.textContent = '*{cursor:crosshair!important}';
      root.append(mark, cursor);
      let start, area, target;
      const show = r => Object.assign(mark.style, {display: 'block', left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px'});
      const under = (x, y) => {
        let el = document.elementFromPoint(x, y);
        for (let inner; (inner = el?.shadowRoot?.elementFromPoint(x, y)) && inner !== el;) el = inner;
        return el;
      };
      const plain = r => ({x: r.x, y: r.y, width: r.width, height: r.height});
      function name(el) {
        const steps = [], doc = el.getRootNode();
        for (let at = el; at?.nodeType === 1 && at !== root && steps.length < 5; at = at.parentElement) {
          const test = at.getAttribute('data-testid');
          let step = at.localName;
          if (at.id && !/\d{4}/.test(at.id)) step += '#' + CSS.escape(at.id);
          else if (test) step += '[data-testid="' + CSS.escape(test) + '"]';
          else step += [...at.classList].filter(c => c.length < 30).slice(0, 2).map(c => '.' + CSS.escape(c)).join('');
          steps.unshift(step);
          const same = doc.querySelectorAll(steps.join(' > '));
          if (same.length === 1) return steps.join(' > ');
          if (same.length > 1 && at.parentElement && [...at.parentElement.children].filter(e => e.matches(step)).length > 1) {
            steps[0] += ':nth-child(' + ([...at.parentElement.children].indexOf(at) + 1) + ')';
            if (doc.querySelectorAll(steps.join(' > ')).length === 1) return steps.join(' > ');
          }
        }
        return steps.join(' > ');
      }
      // Development builds remember which file drew an element.
      function source(el) {
        for (let at = el; at; at = at.parentElement || at.getRootNode().host) {
          const vue = at.__vueParentComponent?.type || at.__vue__?.$options;
          if (vue?.__file) return {file: vue.__file, name: vue.__name || vue.name || ''};
          const svelte = at.__svelte_meta?.loc;
          if (svelte?.file) return {file: svelte.file, line: svelte.line};
          const key = Object.keys(at).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
          if (!key) continue;
          for (let fiber = at[key], i = 0; fiber && i < 60; fiber = fiber._debugOwner || fiber.return, i++) {
            const component = [fiber.type, fiber._debugOwner?.type].find(t => typeof t === 'function');
            const name = component?.displayName || component?.name || '';
            if (fiber._debugSource) return {file: fiber._debugSource.fileName, line: fiber._debugSource.lineNumber, name};
            // Newer versions keep a stack instead, with lines of the built file.
            for (const row of String(fiber._debugStack?.stack || '').split('\n')) {
              const at = /https?:\/\/[^/\s]+\/([^\s?:)]+\.[jt]sx?)/.exec(row);
              if (at && !/node_modules|@react|@vite/.test(at[1])) return {file: at[1], name};
            }
          }
          return;
        }
      }
      function end(result) {
        for (const [type, run] of listeners) removeEventListener(type, run, true);
        mark.remove(); cursor.remove(); delete window.__mioPick;
        // The marks are gone from the screen before it is photographed.
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(result)));
      }
      function finish(box, el) {
        const words = el && {selector: name(el), text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 200),
          html: el.outerHTML.slice(0, 600), source: source(el) || null};
        end({title: document.title, box, ...words});
      }
      const screen = () => ({x: 0, y: 0, width: innerWidth, height: innerHeight});
      const drawn = e => ({x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY),
        width: Math.abs(e.clientX - start.x), height: Math.abs(e.clientY - start.y)});
      const hold = run => e => { e.preventDefault(); e.stopImmediatePropagation(); run?.(e); };
      const listeners = [
        ['pointermove', hold(e => {
          if (start && (area || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6)) return show(area = drawn(e));
          target = under(e.clientX, e.clientY);
          if (target) show(target.getBoundingClientRect());
        })],
        ['pointerdown', hold(e => { if (e.button === 0) { start = {x: e.clientX, y: e.clientY}; target = under(start.x, start.y); } })],
        ['pointerup', hold(e => {
          if (!start) return;
          if (!area) return target ? finish(plain(target.getBoundingClientRect()), target) : end(null);
          // The smallest thing that holds the whole area says where it is.
          let el = under(area.x + area.width / 2, area.y + area.height / 2);
          const holds = r => r.left <= area.x + 2 && r.top <= area.y + 2 && r.right >= area.x + area.width - 2 && r.bottom >= area.y + area.height - 2;
          while (el?.parentElement && !holds(el.getBoundingClientRect())) el = el.parentElement;
          finish(area, el === document.body || el === root ? null : el);
        })],
        ...['mousedown', 'mouseup', 'mousemove', 'mouseover', 'click', 'dblclick', 'contextmenu', 'dragstart', 'selectstart'].map(type => [type, hold()]),
        ['keydown', e => {
          if (e.key === 'Escape') hold(() => end(null))(e);
          else if (e.key === 'Enter') hold(() => finish(screen()))(e);
        }],
      ];
      for (const [type, run] of listeners) addEventListener(type, run, true);
      window.__mioPick = () => end(null);
    });
    """#

    // MARK: Navigation

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame != false, let url = action.request.url else { return .allow }
        if url.absoluteString == "about:blank" || ["blob", "data"].contains(url.scheme ?? "") { return .allow }
        if Self.opens(url) { return .allow }
        // Mail, phone and other apps, when someone clicked for them.
        if action.navigationType == .linkActivated, !["http", "https", "file", "javascript"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
        return .cancel
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard response.isForMainFrame, !response.canShowMIMEType, let url = response.response.url else { return .allow }
        NSWorkspace.shared.open(url)
        return .cancel
    }

    func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // There is one page here, so a new tab opens in its place.
        if let url = action.request.url, Self.opens(url) { view.load(URLRequest(url: url)) }
        return nil
    }

    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        failure = nil
        report()
    }

    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        errors.removeAll()
        report()
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        // Another address took its place, or the browser took it over.
        if code == NSURLErrorCancelled || code == 102 { return }
        failure = [NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost].contains(code) ? "这个地址还没有服务在运行"
            : code == NSURLErrorCannotFindHost ? "找不到这个网址" : error.localizedDescription
        view.isHidden = true
        report()
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }

    // MARK: Questions the page asks

    private func ask(_ text: String, _ view: WKWebView, _ buttons: [String]) async -> Bool {
        guard let window = view.window, window.attachedSheet == nil else { return false }
        let alert = NSAlert()
        alert.messageText = view.url?.host ?? "网页"
        alert.informativeText = String(text.prefix(2000))
        for title in buttons { alert.addButton(withTitle: title) }
        return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
    }

    func webView(_ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async { _ = await ask(message, view, ["好"]) }

    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool { await ask(message, view, ["好", "取消"]) }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        guard let window = view.window, window.attachedSheet == nil else { return nil }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }
}
