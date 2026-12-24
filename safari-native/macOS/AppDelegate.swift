import Cocoa

@main
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let tabs = NSTabViewController()

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let window = NSApp.windows.first(where: { $0.contentViewController is ViewController }),
              let setup = window.contentViewController else { return }
        tabs.tabStyle = .toolbar
        let safariIcon = NSImage(systemSymbolName: "safari", accessibilityDescription: nil)
        for (label, image, controller) in [("Library", NSImage(named: "LibraryIcon"), LibraryViewController()), ("Safari", safariIcon, setup)] {
            let item = NSTabViewItem(viewController: controller)
            item.label = label
            item.image = image
            tabs.addTabViewItem(item)
        }
        if AppAccount.shared.subject == nil { tabs.selectedTabViewItemIndex = 1 }
        window.contentViewController = tabs
        window.styleMask.insert([.resizable, .miniaturizable])
        window.contentMinSize = NSSize(width: 480, height: 420)
        window.setContentSize(NSSize(width: 1080, height: 760))
        window.center()
        window.setFrameAutosaveName("Library")
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let link = urls.first.flatMap({ AppLink($0) }) else { return }
        switch link {
        case .chapter(let url): NSWorkspace.shared.open(url)
        case .library, .signIn: if !tabs.tabViewItems.isEmpty { tabs.selectedTabViewItemIndex = 0 }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
