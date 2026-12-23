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
        view.backgroundColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 16/255, green: 25/255, blue: 29/255, alpha: 1) : AppTheme.paper }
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
    @State private var busy = false

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "books.vertical").font(.system(size: 44)).foregroundStyle(copper).padding(.bottom, 6)
            Text("Your library, in the app").font(.custom("Georgia-Bold", size: 24, relativeTo: .title2)).multilineTextAlignment(.center)
            Text("Sign in to see every novel you save in Safari or any other browser, and to add your reading to a widget.")
                .foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.bottom, 10)
            ForEach(signInProviders) { provider in
                Button { signIn(with: provider) } label: {
                    Label(provider.label, systemImage: provider.id == "apple" ? "apple.logo" : "person.crop.circle.badge.checkmark")
                        .font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.vertical, 14)
                        .foregroundStyle(.white)
                        .background(provider.id == "apple" ? .black : copper, in: RoundedRectangle(cornerRadius: 9))
                        .overlay(RoundedRectangle(cornerRadius: 9).stroke(.white.opacity(0.2)))
                }
                .buttonStyle(.plain)
            }
            if !message.isEmpty { Text(message).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
        }
        .disabled(busy)
        .frame(maxWidth: 360)
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var copper: Color { Color(red: 140/255, green: 56/255, blue: 35/255) }

    private func signIn(with provider: SignInProvider) {
        busy = true
        message = ""
        Task {
            defer { busy = false }
            do { try await AppAccount.shared.signIn(with: provider, from: window()) }
            catch ASWebAuthenticationSessionError.canceledLogin {}
            catch { message = "Sign-in failed: \(error.localizedDescription)" }
        }
    }
}
