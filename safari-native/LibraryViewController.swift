import AuthenticationServices
import SwiftUI
import WebKit

#if os(iOS)
import UIKit
#else
import Cocoa
#endif

/// The Library tab: the reader's library once signed in, sign-in before that.
final class LibraryViewController: PlatformViewController {
    private var host: LibraryHost?
    private var signedOut: PlatformViewController?

    override func loadView() {
#if os(iOS)
        view = UIView()
        view.backgroundColor = Theme.paper.uiColor
#else
        view = NSView(frame: NSRect(x: 0, y: 0, width: 1080, height: 760))
#endif
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        NotificationCenter.default.addObserver(self, selector: #selector(showAccount), name: AppAccount.changed, object: nil)
#if os(iOS)
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(finishBeforeSuspension), name: UIApplication.didEnterBackgroundNotification, object: nil)
#else
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: NSApplication.didBecomeActiveNotification, object: nil)
#endif
        showAccount()
    }

    /// Safari may have signed in, out or to another account meanwhile.
    @objc private func resume() {
        showAccount()
        Task { await host?.sync() }
    }

#if os(iOS)
    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        host?.bottomInset = view.safeAreaInsets.bottom
    }

    /// An edit made just before leaving would otherwise wait for the next visit.
    @objc private func finishBeforeSuspension() {
        guard let host else { return }
        var task = UIBackgroundTaskIdentifier.invalid
        func end() {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask { end() }
        Task {
            await host.sync()
            end()
        }
    }
#endif

    @objc private func showAccount() {
        guard let subject = AppAccount.shared.subject else { return showSignedOut() }
        if host?.subject == subject { return }
        removeContent()
        do {
            let host = try LibraryHost(subject: subject)
            self.host = host
            fill(with: host.webView)
#if os(iOS)
            host.bottomInset = view.safeAreaInsets.bottom
#endif
            host.load()
        } catch {
            showSignedOut(message: "Your library could not be opened: \(error.localizedDescription)")
        }
    }

    private func showSignedOut(message: String = "") {
        if signedOut != nil { return }
        removeContent()
        let prompt = LibrarySignedOutView(message: message) { [weak self] in self?.view.window }
#if os(iOS)
        let controller = UIHostingController(rootView: prompt)
        controller.view.backgroundColor = .clear
#else
        let controller = NSHostingController(rootView: prompt)
#endif
        addChild(controller)
        fill(with: controller.view)
#if os(iOS)
        controller.didMove(toParent: self)
#endif
        signedOut = controller
    }

    private func removeContent() {
        host?.webView.removeFromSuperview()
        host = nil
        signedOut?.view.removeFromSuperview()
        signedOut?.removeFromParent()
        signedOut = nil
    }

    private func fill(with content: PlatformView) {
        content.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: view.topAnchor),
            content.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
    }
}

private struct LibrarySignedOutView: View {
    @State var message: String
    let window: () -> ASPresentationAnchor?

    var body: some View {
        VStack(spacing: 12) {
            Image("LibraryIcon").resizable().frame(width: 52, height: 52).foregroundStyle(Theme.copperInk.color).padding(.bottom, 6)
            Text("Your library").font(Theme.heading(24, relativeTo: .title2)).multilineTextAlignment(.center)
            Text("Sign in to see your saved novels.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.bottom, 10)
            SignInButtons(window: window) { message = $0 }
            if !message.isEmpty { Text(message).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
        }
        .frame(maxWidth: 360)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
