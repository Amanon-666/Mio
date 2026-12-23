import AppKit
import WebKit

extension WKScriptMessage {
    var mioWorkspace: WKWebView? {
        let origin = frameInfo.securityOrigin
        guard frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1",
              origin.port == Page.workspace.rawValue, let web = webView, let url = web.url,
              Page.local(url) == .workspace, web.window != nil, !web.isHiddenOrHasHiddenAncestor else { return nil }
        return web
    }
}

extension WKWebView {
    // CSS client coordinates are relative to the top left of this view.
    // AppKit handles the display origin and backing scale for a view-local popup.
    func mioPoint(x: CGFloat, y: CGFloat) -> NSPoint {
        let scale = pageZoom * magnification
        return NSPoint(x: bounds.minX + x * scale,
                       y: isFlipped ? bounds.minY + y * scale : bounds.maxY - y * scale)
    }
}

@MainActor
final class ConversationMenu: NSObject, WKScriptMessageHandlerWithReply {
    private let isWorkspace: (WKWebView) -> Bool

    private init(isWorkspace: @escaping (WKWebView) -> Bool) {
        self.isWorkspace = isWorkspace
    }

    static func install(on controller: WKUserContentController, isWorkspace: @escaping (WKWebView) -> Bool) {
        controller.addScriptMessageHandler(ConversationMenu(isWorkspace: isWorkspace),
                                           contentWorld: .page, name: "mioContextMenu")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let web = message.mioWorkspace, isWorkspace(web),
              let body = message.body as? [String: Any], let items = body["items"] as? [[String: Any]],
              let x = body["x"] as? CGFloat, let y = body["y"] as? CGFloat, x.isFinite, y.isFinite else {
            replyHandler("", nil)
            return
        }
        let choice = Choice()
        let menu = choice.menu(items)
        if menu.numberOfItems > 0 {
            menu.popUp(positioning: nil, at: web.mioPoint(x: x, y: y), in: web)
        }
        replyHandler(choice.id, nil)
    }

    // Each popup owns its result and shortcuts for the duration of menu tracking.
    @MainActor
    private final class Choice: NSObject {
        private(set) var id = ""

        @objc private func choose(_ sender: NSMenuItem) {
            id = sender.representedObject as! String
        }

        func menu(_ rows: [[String: Any]], title: String = "") -> NSMenu {
            let menu = NSMenu(title: title)
            menu.autoenablesItems = false
            for row in rows {
                if row["separator"] as? Bool == true {
                    menu.addItem(.separator())
                    continue
                }
                guard let label = row["title"] as? String, !label.isEmpty else { continue }
                let item = NSMenuItem(title: label, action: nil, keyEquivalent: "")
                if let children = row["children"] as? [[String: Any]] {
                    item.submenu = self.menu(children, title: label)
                } else if let value = row["id"] as? String, !value.isEmpty {
                    item.representedObject = value
                    item.target = self
                    item.action = #selector(choose(_:))
                    if let key = (row["shortcut"] as? String)?.lowercased(), ["p", "r", "u", "w", "a"].contains(key) {
                        item.keyEquivalent = key
                        item.keyEquivalentModifierMask = []
                    }
                } else {
                    continue
                }
                if let icon = row["icon"] as? String {
                    item.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
                }
                item.isEnabled = row["disabled"] as? Bool != true
                item.subtitle = row["reason"] as? String
                item.state = row["checked"] as? Bool == true ? .on : .off
                menu.addItem(item)
            }
            return menu
        }
    }
}
