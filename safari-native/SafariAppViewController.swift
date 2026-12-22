
import AuthenticationServices
import CryptoKit
import Security
import WebKit


import SafariServices

#if os(iOS)
import UIKit
typealias PlatformViewController = UIViewController
#else
import Cocoa
typealias PlatformViewController = NSViewController
#endif

#if os(iOS)
/// A detail from a Safari screenshot, with an outline drawn separately so
/// the stroke stays legible at every screen width. Coordinates are in the
/// original simulator points, including the part outside the visible crop.
private final class SafariGuideImage: UIView {
    private let outline = UIView()
    private let target: CGRect
    private let sourceWidth: CGFloat

    init(_ name: String, width: CGFloat, visible: ClosedRange<CGFloat>, highlight: CGRect) {
        sourceWidth = width
        target = highlight.offsetBy(dx: 0, dy: -visible.lowerBound)
        super.init(frame: .zero)
        guard let image = UIImage(named: name)?.cgImage else {
            assertionFailure("Missing guide image: \(name)")
            isHidden = true
            return
        }
        let height = visible.upperBound - visible.lowerBound
        let fullHeight = width * CGFloat(image.height) / CGFloat(image.width)
        layer.contents = image
        layer.contentsRect = CGRect(x: 0, y: visible.lowerBound / fullHeight, width: 1, height: height / fullHeight)
        heightAnchor.constraint(equalTo: widthAnchor, multiplier: height / width).isActive = true
        clipsToBounds = true
        layer.cornerRadius = 12
        outline.layer.borderWidth = 3
        outline.layer.borderColor = UIColor(red: 0.88, green: 0.18, blue: 0.06, alpha: 1).cgColor
        addSubview(outline)
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }

    required init?(coder: NSCoder) { fatalError("Use init with a guide image") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let scale = bounds.width / sourceWidth
        outline.frame = target.applying(CGAffineTransform(scaleX: scale, y: scale))
        outline.layer.cornerRadius = outline.bounds.height / 2
    }
}

// Matches the light paper-and-copper palette in src/tokens.css.
private enum AppTheme {
    static let paper = UIColor(red: 246/255, green: 243/255, blue: 238/255, alpha: 1)
    static let sheet = UIColor(red: 255/255, green: 253/255, blue: 250/255, alpha: 1)
    static let ink = UIColor(red: 21/255, green: 52/255, blue: 59/255, alpha: 1)
    static let muted = UIColor(red: 88/255, green: 104/255, blue: 106/255, alpha: 1)
    static let copper = UIColor(red: 173/255, green: 71/255, blue: 46/255, alpha: 1)
    static let copperDark = UIColor(red: 140/255, green: 56/255, blue: 35/255, alpha: 1)
    static let line = UIColor(red: 221/255, green: 212/255, blue: 199/255, alpha: 1)
    static let success = UIColor(red: 100/255, green: 132/255, blue: 111/255, alpha: 1)
    static let danger = UIColor(red: 169/255, green: 80/255, blue: 72/255, alpha: 1)
}
#endif

private let extensionBundleIdentifier = "app.noveltracker.extension.Extension"

// Filled from the site registry by scripts/safari-controller.mjs during packaging.
private let autoTrackedSites: [String] = [] /* SITE_NAMES */

/// Written by the extension (SafariWebExtensionHandler's LastTrackedStore)
/// after each save or followed chapter.
private struct LastTracked {
    let title: String
    let chapterLabel: String
    let chapterURL: URL
    let automatic: Bool
    let at: Date

    static func read() -> LastTracked? {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.noveltracker.status",
            kSecAttrAccount as String: "last-tracked",
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        if let group = Bundle.main.object(forInfoDictionaryKey: "NovelTrackerKeychainAccessGroup") as? String, !group.isEmpty {
            query[kSecAttrAccessGroup as String] = group
        }
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data,
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let url = value["chapterUrl"].flatMap(URL.init(string:)),
              let at = value["at"].flatMap({ ISO8601DateFormatter.withFractionalSeconds.date(from: $0) })
        else { return nil }
        return LastTracked(
            title: value["title"] ?? "",
            chapterLabel: value["chapterLabel"] ?? "",
            chapterURL: url,
            automatic: value["source"] == "auto",
            at: at
        )
    }
}

private extension ISO8601DateFormatter {
    static let withFractionalSeconds: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
}
private let issuer = "https://auth.novel.bghimire.com/realms/novel-tracker"
private let apiBaseURL = "https://api.novel.bghimire.com"
private let apiVersion = "v1"
private let clientID = "novel-tracker-extension"
private let callbackURL = "noveltracker://oauth/callback"

/// Mirrors `AUTH_PROVIDERS` in src/lib/config.js. Both providers are brokered
/// by Keycloak, so one authorization-code + PKCE flow serves both and only
/// `kc_idp_hint` differs — the app and the extension sign in the same way.
///
/// Sign in with Apple is required by App Store guideline 4.8. Because it is
/// brokered rather than native, the same account also works from Chrome and
/// Firefox, where a native Apple flow would not exist.
struct SignInProvider {
    let id: String
    let label: String
    let idpHint: String
}

let signInProviders = [
    SignInProvider(id: "google", label: "Sign in with Google", idpHint: "google"),
    SignInProvider(id: "apple", label: "Sign in with Apple", idpHint: "apple")
]

private enum AppSessionStore {
    static let service = "app.noveltracker.auth"
    static let account = "keycloak-session"

    static func read() throws -> [String: Any]? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return try JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    static func write(_ session: [String: Any]) throws {
        let data = try JSONSerialization.data(withJSONObject: session)
        let query = baseQuery()
        let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var add = query
            attributes.forEach { add[$0.key] = $0.value }
            let addStatus = SecItemAdd(add as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(addStatus)) }
        } else if status != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    static func clear() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    private static func baseQuery() -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        if let group = Bundle.main.object(forInfoDictionaryKey: "NovelTrackerKeychainAccessGroup") as? String, !group.isEmpty {
            query[kSecAttrAccessGroup as String] = group
        }
        return query
    }
}

class ViewController: PlatformViewController, WKNavigationDelegate, WKScriptMessageHandler, ASWebAuthenticationPresentationContextProviding {
    @IBOutlet var webView: WKWebView!
    private var authenticationSession: ASWebAuthenticationSession?
#if os(iOS)
    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let iconContainer = UIView()
    private let iconImageView = UIImageView()
    private let titleLabel = UILabel()
    private let subtitleLabel = UILabel()
    private let extensionCard = UIView()
    private let extensionStack = UIStackView()
    private let extensionIconView = UIImageView()
    private let extensionTitleLabel = UILabel()
    private let extensionDetailLabel = UILabel()
    private let extensionActionButton = UIButton(type: .system)
    private var enableStepBadge: UILabel?
    private let lastTrackedCard = UIView()
    private let lastTrackedKicker = UILabel()
    private let lastTrackedTitle = UILabel()
    private let lastTrackedDetail = UILabel()
    private let lastTrackedButton = UIButton(type: .system)
    private let sitesButton = UIButton(type: .system)
    private var lastTracked: LastTracked?
    private var extensionEnabled: Bool?
    private let statusCard = UIView()
    private let statusIconView = UIImageView()
    private let statusTitleLabel = UILabel()
    private let statusDetailLabel = UILabel()
    private let guideButton = UIButton(type: .system)
    private var guideExpanded: Bool?
    private let setupStack = UIStackView()
    private let signInStack = UIStackView()
    private var signInButtons: [UIButton] = []
    private let signOutButton = UIButton(type: .system)
    private let deleteAccountButton = UIButton(type: .system)
#endif

    override func viewDidLoad() {
        super.viewDidLoad()
#if os(iOS)
        configureIOSView()
        refreshIOSView()
        refreshFromSafari()
        // Readers leave for Settings or Safari to switch the extension on and
        // read; show the result when they come back.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(refreshFromSafari),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
#else
        webView.navigationDelegate = self
        webView.configuration.userContentController.add(self, name: "controller")
        webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
#endif
    }

#if os(iOS)
    private func configureIOSView() {
        webView?.isHidden = true
        overrideUserInterfaceStyle = .light
        view.backgroundColor = AppTheme.paper
        view.tintColor = AppTheme.copperDark

        // MARK: - Scroll container

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        contentStack.axis = .vertical
        contentStack.spacing = 20
        contentStack.alignment = .fill

        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)
        let contentWidth = contentStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -48)
        // Above the labels' default compression resistance (750) so multi-line text wraps
        // instead of widening the stack, below required so the 560pt cap wins on iPad.
        contentWidth.priority = UILayoutPriority(999)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scrollView.contentLayoutGuide.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 24),
            contentStack.centerXAnchor.constraint(equalTo: scrollView.frameLayoutGuide.centerXAnchor),
            contentStack.widthAnchor.constraint(lessThanOrEqualToConstant: 560),
            contentWidth,
            contentStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -24)
        ])

        // MARK: - Hero

        iconContainer.translatesAutoresizingMaskIntoConstraints = false
        iconContainer.backgroundColor = .clear
        iconContainer.layer.cornerRadius = 14
        iconContainer.layer.cornerCurve = .continuous

        iconImageView.translatesAutoresizingMaskIntoConstraints = false
        iconImageView.image = UIImage(named: "LargeIcon")
        iconImageView.contentMode = .scaleAspectFit

        iconContainer.addSubview(iconImageView)

        NSLayoutConstraint.activate([
            iconContainer.widthAnchor.constraint(equalToConstant: 76),
            iconContainer.heightAnchor.constraint(equalToConstant: 76),

            iconImageView.centerXAnchor.constraint(equalTo: iconContainer.centerXAnchor),
            iconImageView.centerYAnchor.constraint(equalTo: iconContainer.centerYAnchor),
            iconImageView.widthAnchor.constraint(equalTo: iconContainer.widthAnchor),
            iconImageView.heightAnchor.constraint(equalTo: iconContainer.heightAnchor)
        ])

        let iconWrapper = UIView()
        iconWrapper.addSubview(iconContainer)
        iconContainer.translatesAutoresizingMaskIntoConstraints = false

        NSLayoutConstraint.activate([
            iconContainer.centerXAnchor.constraint(equalTo: iconWrapper.centerXAnchor),
            iconContainer.topAnchor.constraint(equalTo: iconWrapper.topAnchor),
            iconContainer.bottomAnchor.constraint(equalTo: iconWrapper.bottomAnchor)
        ])

        titleLabel.text = "Novel Tracker"
        titleLabel.font = UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: UIFont(name: "Georgia-Bold", size: 30) ?? .preferredFont(forTextStyle: .largeTitle))
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.numberOfLines = 0
        titleLabel.textAlignment = .center
        titleLabel.textColor = AppTheme.ink

        subtitleLabel.text = "Remembers where you stopped reading on novel sites in Safari, and takes you back there."
        subtitleLabel.font = .preferredFont(forTextStyle: .body)
        subtitleLabel.textColor = AppTheme.muted
        subtitleLabel.textAlignment = .center
        subtitleLabel.numberOfLines = 0

        let heroStack = UIStackView(arrangedSubviews: [
            iconWrapper,
            titleLabel,
            subtitleLabel
        ])

        heroStack.axis = .vertical
        heroStack.spacing = 12
        heroStack.alignment = .fill

        contentStack.addArrangedSubview(heroStack)

        // MARK: - Extension status

        // The reading features all live in the Safari extension, so whether
        // it is switched on is the first thing this screen answers.
        configureExtensionCard()
        contentStack.addArrangedSubview(extensionCard)

        // MARK: - Last tracked

        configureLastTrackedCard()
        contentStack.addArrangedSubview(lastTrackedCard)

        // MARK: - Account status card

        statusCard.backgroundColor = AppTheme.sheet
        statusCard.layer.cornerRadius = 14
        statusCard.layer.borderWidth = 1
        statusCard.layer.borderColor = AppTheme.line.cgColor
        statusCard.layer.cornerCurve = .continuous

        statusIconView.translatesAutoresizingMaskIntoConstraints = false
        statusIconView.contentMode = .scaleAspectFit
        statusIconView.tintColor = AppTheme.muted

        statusTitleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        statusTitleLabel.textColor = AppTheme.ink
        statusTitleLabel.numberOfLines = 0

        statusDetailLabel.font = .preferredFont(forTextStyle: .subheadline)
        statusDetailLabel.textColor = AppTheme.muted
        statusDetailLabel.numberOfLines = 0

        let statusTextStack = UIStackView(arrangedSubviews: [
            statusTitleLabel,
            statusDetailLabel
        ])
        statusTextStack.axis = .vertical
        statusTextStack.spacing = 4

        let statusRow = UIStackView(arrangedSubviews: [
            statusIconView,
            statusTextStack
        ])
        statusRow.axis = .horizontal
        statusRow.spacing = 14
        statusRow.alignment = .center
        statusRow.translatesAutoresizingMaskIntoConstraints = false

        statusCard.addSubview(statusRow)

        NSLayoutConstraint.activate([
            statusIconView.widthAnchor.constraint(equalToConstant: 32),
            statusIconView.heightAnchor.constraint(equalToConstant: 32),

            statusRow.topAnchor.constraint(equalTo: statusCard.topAnchor, constant: 18),
            statusRow.leadingAnchor.constraint(equalTo: statusCard.leadingAnchor, constant: 18),
            statusRow.trailingAnchor.constraint(equalTo: statusCard.trailingAnchor, constant: -18),
            statusRow.bottomAnchor.constraint(equalTo: statusCard.bottomAnchor, constant: -18)
        ])


        // MARK: - Sign-in buttons

        signInStack.axis = .vertical
        signInStack.spacing = 12
        signInStack.alignment = .fill

        // One button per entry in `signInProviders`, so adding a provider means
        // adding a line there rather than another bespoke button here.
        signInButtons = signInProviders.enumerated().map { index, provider in
            let button = UIButton(type: .system)
            var config = UIButton.Configuration.filled()
            config.title = provider.label
            config.imagePadding = 10
            config.cornerStyle = .fixed
            config.background.cornerRadius = 9
            config.contentInsets = NSDirectionalEdgeInsets(
                top: 15,
                leading: 20,
                bottom: 15,
                trailing: 20
            )

            if provider.id == "apple" {
                // Apple requires its own mark and a black or white ground for
                // this button; the copper theme does not apply here.
                config.image = UIImage(systemName: "apple.logo")
                config.baseBackgroundColor = .black
                config.baseForegroundColor = .white
            } else {
                config.image = UIImage(systemName: "person.crop.circle.badge.checkmark")
                config.baseBackgroundColor = AppTheme.copperDark
                config.baseForegroundColor = .white
            }

            button.configuration = config
            button.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
            button.tag = index
            button.addTarget(self, action: #selector(signInTapped(_:)), for: .touchUpInside)
            return button
        }

        signInButtons.forEach(signInStack.addArrangedSubview)

        // Keep this guidance short enough for compact iPhone layouts. The
        // account-switch confirmation carries the fuller explanation only
        // when it becomes relevant.
        let providerNoteLabel = UILabel()
        providerNoteLabel.text = "Use the same sign-in on each device."
        providerNoteLabel.font = .preferredFont(forTextStyle: .footnote)
        providerNoteLabel.textColor = AppTheme.muted
        providerNoteLabel.textAlignment = .center
        providerNoteLabel.numberOfLines = 0
        signInStack.addArrangedSubview(providerNoteLabel)

        // MARK: - Optional sync

        let accountTitleLabel = UILabel()
        accountTitleLabel.text = "Sync across devices"
        accountTitleLabel.font = UIFontMetrics(forTextStyle: .title2).scaledFont(for: UIFont(name: "Georgia-Bold", size: 20) ?? .preferredFont(forTextStyle: .title2))
        accountTitleLabel.adjustsFontForContentSizeCategory = true
        accountTitleLabel.numberOfLines = 0
        accountTitleLabel.textColor = AppTheme.ink

        let accountNoteLabel = UILabel()
        accountNoteLabel.text = "Optional. Your library works without an account; sign in to keep it in step on your other devices and browsers."
        accountNoteLabel.font = .preferredFont(forTextStyle: .subheadline)
        accountNoteLabel.adjustsFontForContentSizeCategory = true
        accountNoteLabel.textColor = AppTheme.muted
        accountNoteLabel.numberOfLines = 0

        let accountContainer = UIStackView(arrangedSubviews: [
            accountTitleLabel,
            accountNoteLabel,
            statusCard,
            signInStack
        ])
        accountContainer.axis = .vertical
        accountContainer.spacing = 12
        accountContainer.setCustomSpacing(16, after: accountNoteLabel)
        accountContainer.setCustomSpacing(16, after: statusCard)

        contentStack.addArrangedSubview(accountContainer)

        // MARK: - Sign out and account deletion

        signOutButton.setTitle("Sign Out", for: .normal)
        signOutButton.setTitleColor(AppTheme.muted, for: .normal)
        signOutButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .medium)
        signOutButton.addTarget(self, action: #selector(signOut), for: .touchUpInside)

        contentStack.addArrangedSubview(signOutButton)

        // Account creation happens in this app on iOS, so account deletion has
        // to be reachable here too (App Store guideline 5.1.1(v)).
        deleteAccountButton.setTitle("Delete Account", for: .normal)
        deleteAccountButton.setTitleColor(AppTheme.danger, for: .normal)
        deleteAccountButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        deleteAccountButton.addTarget(self, action: #selector(confirmDeleteAccount), for: .touchUpInside)

        contentStack.addArrangedSubview(deleteAccountButton)
    }

    private func configureExtensionCard() {
        extensionCard.backgroundColor = AppTheme.sheet
        extensionCard.layer.cornerRadius = 14
        extensionCard.layer.borderWidth = 1
        extensionCard.layer.borderColor = AppTheme.line.cgColor
        extensionCard.layer.cornerCurve = .continuous

        extensionIconView.translatesAutoresizingMaskIntoConstraints = false
        extensionIconView.contentMode = .scaleAspectFit

        extensionTitleLabel.font = .systemFont(ofSize: 17, weight: .semibold)
        extensionTitleLabel.textColor = AppTheme.ink
        extensionTitleLabel.numberOfLines = 0

        extensionDetailLabel.font = .preferredFont(forTextStyle: .subheadline)
        extensionDetailLabel.adjustsFontForContentSizeCategory = true
        extensionDetailLabel.textColor = AppTheme.muted
        extensionDetailLabel.numberOfLines = 0

        var config = UIButton.Configuration.filled()
        config.title = "Turn On in Settings"
        config.image = UIImage(systemName: "gear")
        config.imagePadding = 8
        config.cornerStyle = .fixed
        config.background.cornerRadius = 9
        config.baseBackgroundColor = AppTheme.copperDark
        config.baseForegroundColor = .white
        config.contentInsets = NSDirectionalEdgeInsets(top: 13, leading: 18, bottom: 13, trailing: 18)
        extensionActionButton.configuration = config
        extensionActionButton.addTarget(self, action: #selector(openExtensionSettings), for: .touchUpInside)

        let textStack = UIStackView(arrangedSubviews: [extensionTitleLabel, extensionDetailLabel])
        textStack.axis = .vertical
        textStack.spacing = 4

        let row = UIStackView(arrangedSubviews: [extensionIconView, textStack])
        row.axis = .horizontal
        row.spacing = 14
        row.alignment = .center

        configureGuide()
        extensionStack.addArrangedSubview(row)
        extensionStack.addArrangedSubview(guideButton)
        extensionStack.axis = .vertical
        extensionStack.spacing = 16
        extensionStack.translatesAutoresizingMaskIntoConstraints = false
        extensionCard.addSubview(extensionStack)

        NSLayoutConstraint.activate([
            extensionIconView.widthAnchor.constraint(equalToConstant: 32),
            extensionIconView.heightAnchor.constraint(equalToConstant: 32),
            extensionStack.topAnchor.constraint(equalTo: extensionCard.topAnchor, constant: 18),
            extensionStack.leadingAnchor.constraint(equalTo: extensionCard.leadingAnchor, constant: 18),
            extensionStack.trailingAnchor.constraint(equalTo: extensionCard.trailingAnchor, constant: -18),
            extensionStack.bottomAnchor.constraint(equalTo: extensionCard.bottomAnchor, constant: -18)
        ])

        applyExtensionState(nil)
    }

    /// iOS 26.2 lets the app ask Safari whether the extension is switched on,
    /// so the card can say so instead of always showing setup. Earlier
    /// versions can't tell; there the card points at the steps below.
    @objc private func refreshFromSafari() {
        lastTracked = LastTracked.read()
        applyLastTracked()
        refreshExtensionState()
    }

    private func refreshExtensionState() {
        guard #available(iOS 26.2, *) else { return applyExtensionState(nil) }
        SFSafariExtensionManager.getStateOfExtension(withIdentifier: extensionBundleIdentifier) { [weak self] state, error in
            DispatchQueue.main.async {
                self?.applyExtensionState(error == nil ? state?.isEnabled : nil)
            }
        }
    }

    /// `true`: on; `false`: installed but switched off; `nil`: unknown.
    private func applyExtensionState(_ reported: Bool?) {
        extensionEnabled = reported
        // Before iOS 26.2 Safari can't be asked, but a chapter the extension
        // reported is proof enough that it has been switched on.
        let enabled = reported ?? (lastTracked == nil ? nil : true)
        switch enabled {
        case true?:
            extensionIconView.image = UIImage(systemName: "checkmark.circle.fill")
            extensionIconView.tintColor = AppTheme.success
            extensionTitleLabel.text = "Novel Tracker is on in Safari"
            extensionDetailLabel.text = "You’re ready to try a chapter."
            extensionActionButton.isHidden = true
        case false?:
            extensionIconView.image = UIImage(systemName: "exclamationmark.circle.fill")
            extensionIconView.tintColor = AppTheme.copper
            extensionTitleLabel.text = "Novel Tracker is off in Safari"
            extensionDetailLabel.text = "Turn it on once, then allow access on each reading site."
            extensionActionButton.isHidden = false
        case nil:
            extensionIconView.image = UIImage(systemName: "safari")
            extensionIconView.tintColor = AppTheme.muted
            extensionTitleLabel.text = "Turn on Novel Tracker in Safari"
            extensionDetailLabel.text = "Open the Safari guide for setup and your first bookmark."
            if #available(iOS 26.2, *) { extensionActionButton.isHidden = false }
            else { extensionActionButton.isHidden = true }
        }

        updateGuide()
        let done = enabled == true
        enableStepBadge?.text = done ? "\u{2713}" : "1"
        enableStepBadge?.backgroundColor = done ? AppTheme.success : AppTheme.copperDark
        enableStepBadge?.accessibilityLabel = done ? "Done" : "Step 1"
    }

    private func configureLastTrackedCard() {
        lastTrackedCard.backgroundColor = AppTheme.sheet
        lastTrackedCard.layer.cornerRadius = 14
        lastTrackedCard.layer.borderWidth = 1
        lastTrackedCard.layer.borderColor = AppTheme.line.cgColor
        lastTrackedCard.layer.cornerCurve = .continuous

        lastTrackedKicker.font = .systemFont(ofSize: 12, weight: .bold)
        lastTrackedKicker.textColor = AppTheme.copperDark

        lastTrackedTitle.font = UIFontMetrics(forTextStyle: .title3).scaledFont(for: UIFont(name: "Georgia-Bold", size: 20) ?? .preferredFont(forTextStyle: .title3))
        lastTrackedTitle.adjustsFontForContentSizeCategory = true
        lastTrackedTitle.textColor = AppTheme.ink
        lastTrackedTitle.numberOfLines = 0

        lastTrackedDetail.font = .preferredFont(forTextStyle: .subheadline)
        lastTrackedDetail.adjustsFontForContentSizeCategory = true
        lastTrackedDetail.textColor = AppTheme.muted
        lastTrackedDetail.numberOfLines = 0

        var config = UIButton.Configuration.tinted()
        config.imagePadding = 8
        config.cornerStyle = .fixed
        config.background.cornerRadius = 9
        config.baseBackgroundColor = AppTheme.copper
        config.baseForegroundColor = AppTheme.copperDark
        config.image = UIImage(systemName: "safari")
        config.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16)
        lastTrackedButton.configuration = config
        lastTrackedButton.addTarget(self, action: #selector(openLastTrackedInSafari), for: .touchUpInside)

        sitesButton.setTitle("Supported sites", for: .normal)
        let sitesHeight = sitesButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        sitesHeight.priority = UILayoutPriority(999) // Allow the stack to hide it after the first save.
        sitesHeight.isActive = true
        sitesButton.addTarget(self, action: #selector(showSupportedSites), for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [lastTrackedKicker, lastTrackedTitle, lastTrackedDetail, lastTrackedButton, sitesButton])
        stack.axis = .vertical
        stack.spacing = 6
        stack.setCustomSpacing(14, after: lastTrackedDetail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        lastTrackedCard.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: lastTrackedCard.topAnchor, constant: 18),
            stack.leadingAnchor.constraint(equalTo: lastTrackedCard.leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: lastTrackedCard.trailingAnchor, constant: -18),
            stack.bottomAnchor.constraint(equalTo: lastTrackedCard.bottomAnchor, constant: -18)
        ])
    }

    private func applyLastTracked() {
        sitesButton.isHidden = lastTracked != nil
        lastTrackedDetail.isHidden = lastTracked == nil
        lastTrackedKicker.isHidden = lastTracked == nil
        if let tracked = lastTracked {
            lastTrackedKicker.text = "LAST TRACKED"
            lastTrackedTitle.text = tracked.title.isEmpty ? tracked.chapterURL.host ?? "Your novel" : tracked.title
            let when = RelativeDateTimeFormatter().localizedString(for: tracked.at, relativeTo: Date())
            let how = tracked.automatic ? "followed automatically" : "saved"
            lastTrackedDetail.text = [tracked.chapterLabel, "\(how) \(when)"]
                .filter { !$0.isEmpty }
                .joined(separator: " \u{00B7} ")
            lastTrackedButton.configuration?.title = "Continue in Safari"
        } else {
            lastTrackedTitle.text = "Save your first chapter"
            lastTrackedButton.configuration?.title = "Browse Royal Road"
        }
        // Re-apply with the new evidence, keeping what Safari last reported.
        applyExtensionState(extensionEnabled)
    }

    /// Opens the last chapter, or a supported site to try it on, in Safari
    /// specifically: the extension only runs there, and a plain https link
    /// would go to whatever the reader's default browser is.
    @objc private func openLastTrackedInSafari() {
        openInSafari(lastTracked?.chapterURL ?? URL(string: "https://www.royalroad.com/fictions/best-rated")!)
    }

    @objc private func showSupportedSites() {
        let alert = UIAlertController(title: "Automatic tracking",
            message: ListFormatter.localizedString(byJoining: autoTrackedSites) + ". On other sites, save each chapter manually.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Done", style: .default))
        present(alert, animated: true)
    }

    @objc private func openSampleChapter() {
        openInSafari(URL(string: "https://wanderinginn.com/2017/03/03/rw1-00/")!)
    }

    private func openInSafari(_ target: URL) {
        let inSafari = URL(string: "x-safari-\(target.absoluteString)")
        guard let inSafari else { return UIApplication.shared.open(target) }
        UIApplication.shared.open(inSafari) { opened in
            if !opened { UIApplication.shared.open(target) }
        }
    }

    /// Opens Novel Tracker's own page under Settings, Apps, Safari,
    /// Extensions (iOS 26.2+), where it can be switched on and allowed on
    /// every website in one place.
    @objc private func openExtensionSettings() {
        if #available(iOS 26.2, *) {
            SFSafariSettings.openExtensionsSettings(forIdentifiers: [extensionBundleIdentifier]) { [weak self] error in
                if error != nil { DispatchQueue.main.async { self?.showSettingsPath() } }
            }
        } else {
            showSettingsPath()
        }
    }

    private func showSettingsPath() {
        guideExpanded = true
        updateGuide()
        let alert = UIAlertController(title: "Open Settings manually",
            message: "Go to Safari → Extensions → Novel Tracker. On iOS 18 or later, look under Apps for Safari.",
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    private func configureGuide() {
        var config = UIButton.Configuration.tinted()
        config.baseForegroundColor = AppTheme.copperDark
        config.imagePlacement = .trailing
        config.imagePadding = 10
        config.title = "Step-by-step Safari guide"
        guideButton.configuration = config
        guideButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        guideButton.addTarget(self, action: #selector(toggleGuide), for: .touchUpInside)

        setupStack.axis = .vertical
        setupStack.spacing = 18
        let settingsHelp: String
        if #available(iOS 26.2, *) {
            settingsHelp = "Switch on Allow Extension, then return here."
        } else {
            settingsHelp = "In Settings, open Safari → Extensions → Novel Tracker and switch on Allow Extension. On iOS 18 or later, find Safari under Apps."
        }
        let enable = makeSetupRow(
            number: "1", title: "Turn on Novel Tracker",
            detail: settingsHelp, example: extensionActionButton
        )
        enableStepBadge = enable.badge
        setupStack.addArrangedSubview(enable.view)

        let sample = UIButton(type: .system)
        var link = UIButton.Configuration.tinted()
        link.title = "Try a chapter in Safari"
        link.image = UIImage(systemName: "safari")
        link.imagePadding = 6
        link.baseForegroundColor = AppTheme.copperDark
        sample.configuration = link
        sample.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        sample.addTarget(self, action: #selector(openSampleChapter), for: .touchUpInside)
        setupStack.addArrangedSubview(makeSetupRow(
            number: "2", title: "Open a chapter",
            detail: "Use your own novel or try chapter 1.00 of The Wandering Inn.", example: sample
        ).view)
        setupStack.addArrangedSubview(makeSetupRow(
            number: "3", title: "Allow site access",
            detail: "Tap the Page Menu beside the address in Safari. On older versions, look for aA.",
            example: accessExamples()
        ).view)
        setupStack.addArrangedSubview(makeSetupRow(
            number: "4", title: "Save your place",
            detail: "Check the title and chapter in the Safari popup, then tap Save bookmark.",
            example: SafariGuideImage("SafariPopup", width: 428, visible: 638...846,
                highlight: CGRect(x: 17, y: 785, width: 394, height: 54))
        ).view)
        setupStack.addArrangedSubview(makeSetupRow(
            number: "5", title: "Return to your chapter",
            detail: "Open Novel Tracker again and tap the books icon at the top right.",
            example: libraryExamples()
        ).view)
    }

    private func accessExamples() -> UIStackView {
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 8
        stack.addArrangedSubview(SafariGuideImage("SafariBar", width: 248, visible: 0...48,
            highlight: CGRect(x: 3, y: 3, width: 42, height: 42)))
        stack.addArrangedSubview(guideCaption("Tap Novel Tracker. If it’s missing, turn it on in Manage Extensions."))
        stack.addArrangedSubview(SafariGuideImage("SafariMenu", width: 428, visible: 561...926,
            highlight: CGRect(x: 19, y: 788, width: 390, height: 57)))
        stack.addArrangedSubview(guideCaption("If asked, tap Always Allow… and choose just this site. For temporary access, choose Allow for One Day."))
        stack.addArrangedSubview(SafariGuideImage("SafariPermission", width: 320, visible: 203...378,
            highlight: CGRect(x: 12, y: 262, width: 296, height: 56)))
        return stack
    }

    private func libraryExamples() -> UIStackView {
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 8
        stack.addArrangedSubview(SafariGuideImage("SafariPopup", width: 428, visible: 430...567,
            highlight: CGRect(x: 365, y: 509, width: 47, height: 47)))
        stack.addArrangedSubview(guideCaption("Tap the right arrow beside your novel to reopen the saved chapter."))
        stack.addArrangedSubview(SafariGuideImage("SafariLibrary", width: 428, visible: 289...394,
            highlight: CGRect(x: 362, y: 334, width: 56, height: 56)))
        return stack
    }

    private func guideCaption(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = AppTheme.muted
        label.numberOfLines = 0
        return label
    }

    @objc private func toggleGuide() {
        guideExpanded = setupStack.superview == nil
        updateGuide()
    }

    private func updateGuide() {
        // Stay open for a new reader returning from Settings. Respect manual
        // toggles even when Safari reports a state change in the background.
        let expanded = guideExpanded ?? (lastTracked == nil || extensionEnabled == false)
        // Hiding the arranged stack forces its height to zero. The guide images'
        // aspect ratios would then squeeze the width of the entire page.
        if expanded {
            if setupStack.superview == nil { extensionStack.addArrangedSubview(setupStack) }
        } else {
            setupStack.removeFromSuperview()
        }
        guideButton.configuration?.image = UIImage(systemName: expanded ? "chevron.up" : "chevron.down")
        guideButton.accessibilityValue = expanded ? "Expanded" : "Collapsed"
    }

    private func makeSetupRow(
        number: String,
        title: String,
        detail: String,
        example: UIView
    ) -> (view: UIView, badge: UILabel) {
        let numberLabel = UILabel()
        numberLabel.text = number
        numberLabel.textAlignment = .center
        numberLabel.font = .systemFont(ofSize: 14, weight: .bold)
        numberLabel.textColor = .white
        numberLabel.backgroundColor = AppTheme.copperDark
        numberLabel.layer.cornerRadius = 14
        numberLabel.layer.masksToBounds = true
        numberLabel.translatesAutoresizingMaskIntoConstraints = false

        NSLayoutConstraint.activate([
            numberLabel.widthAnchor.constraint(equalToConstant: 28),
            numberLabel.heightAnchor.constraint(equalToConstant: 28)
        ])

        let titleLabel = UILabel()
        titleLabel.text = title
        titleLabel.font = .preferredFont(forTextStyle: .headline)
        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.textColor = AppTheme.ink
        titleLabel.numberOfLines = 0

        let detailLabel = UILabel()
        detailLabel.text = detail
        detailLabel.font = .preferredFont(forTextStyle: .subheadline)
        detailLabel.adjustsFontForContentSizeCategory = true
        detailLabel.textColor = AppTheme.muted
        detailLabel.numberOfLines = 0

        let textStack = UIStackView(arrangedSubviews: [
            titleLabel,
            detailLabel,
            example
        ])
        textStack.axis = .vertical
        textStack.spacing = 4
        textStack.setCustomSpacing(8, after: detailLabel)

        let row = UIStackView(arrangedSubviews: [
            numberLabel,
            textStack
        ])
        row.axis = .horizontal
        row.spacing = 12
        row.alignment = .top

        return (row, numberLabel)
    }

    private func refreshIOSView(message: String? = nil) {
        let session = try? AppSessionStore.read()
        let signedIn = session != nil

        let identity =
            (session?["name"] as? String)
                .flatMap { $0.isEmpty ? nil : $0 }
            ?? (session?["email"] as? String)
                .flatMap { $0.isEmpty ? nil : $0 }

        let providerLabel = (session?["provider"] as? String).flatMap { id in
            signInProviders.first { $0.id == id }?.label.replacingOccurrences(of: "Sign in with ", with: "")
        }

        if signedIn {
            statusIconView.image = UIImage(systemName: "checkmark.circle.fill")
            statusIconView.tintColor = AppTheme.success

            statusTitleLabel.text = "You're signed in"

            switch (identity, providerLabel) {
            case let (identity?, provider?):
                statusDetailLabel.text = "Signed in as \(identity) with \(provider)"
            case let (identity?, nil):
                statusDetailLabel.text = "Signed in as \(identity)"
            case let (nil, provider?):
                statusDetailLabel.text = "Signed in with \(provider)"
            default:
                statusDetailLabel.text = "Your Novel Tracker account is ready."
            }
        } else {
            statusIconView.image = UIImage(systemName: "icloud.slash")
            statusIconView.tintColor = AppTheme.muted

            statusTitleLabel.text = "Cloud sync is off"
            statusDetailLabel.text =
                "Sign in to sync your library with the Safari extension."
        }

        if let message {
            statusDetailLabel.text = message
        }

        signInStack.isHidden = signedIn
        signOutButton.isHidden = !signedIn
        deleteAccountButton.isHidden = !signedIn
    }

    private func setSignInEnabled(_ enabled: Bool) {
        signInButtons.forEach { $0.isEnabled = enabled }
    }

    @objc private func signInTapped(_ sender: UIButton) {
        guard signInProviders.indices.contains(sender.tag) else { return }
        signIn(provider: signInProviders[sender.tag])
    }

    private func signIn(provider: SignInProvider) {
        setSignInEnabled(false)
        let verifier = randomValue(byteCount: 48)
        let state = randomValue(byteCount: 24)
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
        var parts = URLComponents(string: "\(issuer)/protocol/openid-connect/auth")!
        parts.queryItems = [
            .init(name: "client_id", value: clientID), .init(name: "redirect_uri", value: callbackURL),
            .init(name: "response_type", value: "code"), .init(name: "scope", value: "openid profile email offline_access"),
            .init(name: "state", value: state), .init(name: "nonce", value: randomValue(byteCount: 24)),
            .init(name: "code_challenge", value: challenge), .init(name: "code_challenge_method", value: "S256"),
            .init(name: "kc_idp_hint", value: provider.idpHint)
        ]
        let session = ASWebAuthenticationSession(url: parts.url!, callbackURLScheme: "noveltracker") { [weak self] url, error in
            DispatchQueue.main.async { self?.setSignInEnabled(true) }
            guard let self else { return }
            if let error { return DispatchQueue.main.async { self.refreshIOSView(message: error.localizedDescription) } }
            guard let url, let values = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  values.queryItems?.first(where: { $0.name == "state" })?.value == state,
                  let code = values.queryItems?.first(where: { $0.name == "code" })?.value else {
                return DispatchQueue.main.async { self.refreshIOSView(message: "The authorization response could not be verified. Please try again.") }
            }
            self.exchange(code: code, verifier: verifier, provider: provider)
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        authenticationSession = session
        if !session.start() {
            setSignInEnabled(true)
            refreshIOSView(message: "Could not open \(provider.label).")
        }
    }

    private func exchange(code: String, verifier: String, provider: SignInProvider) {
        var request = URLRequest(url: URL(string: "\(issuer)/protocol/openid-connect/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = formEncoded(["grant_type": "authorization_code", "client_id": clientID, "redirect_uri": callbackURL, "code": code, "code_verifier": verifier]).data(using: .utf8)
        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            guard let self else { return }
            do {
                if let error { throw error }
                guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode), let data else { throw OAuthError.tokenExchange }
                guard let tokens = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let access = tokens["access_token"] as? String, let refresh = tokens["refresh_token"] as? String else { throw OAuthError.tokenExchange }
                let idToken = tokens["id_token"] as? String ?? ""
                let claims = decodeJWT(idToken.isEmpty ? access : idToken)
                let expires = (tokens["expires_in"] as? NSNumber)?.doubleValue ?? 300
                try AppSessionStore.write([
                    "accessToken": access, "refreshToken": refresh, "idToken": idToken,
                    "expiresAt": Date().timeIntervalSince1970 * 1000 + max(0, expires - 30) * 1000,
                    "subject": claims["sub"] as? String ?? "", "email": claims["email"] as? String ?? "",
                    "name": claims["name"] as? String ?? claims["preferred_username"] as? String ?? "",
                    // Keycloak's `provider` claim when the mapper is present,
                    // otherwise the button that was tapped. The extension reads
                    // this out of the shared keychain session, and account
                    // deletion needs it to know whether to revoke an Apple grant.
                    "provider": claims["provider"] as? String ?? provider.id
                ])
                DispatchQueue.main.async { self.refreshIOSView() }
            } catch { DispatchQueue.main.async { self.refreshIOSView(message: "Sign-in failed: \(error.localizedDescription)") } }
        }.resume()
    }

    @objc private func signOut() { do { try AppSessionStore.clear(); refreshIOSView() } catch { refreshIOSView(message: error.localizedDescription) } }

    // MARK: - Account deletion

    /// Keycloak access tokens are short-lived (minutes), and the reader may have
    /// left this screen open far longer than that, so the stored token is
    /// refreshed before use rather than sent straight to a 401.
    private func withAccessToken(_ completion: @escaping (Result<String, Error>) -> Void) {
        guard let session = try? AppSessionStore.read(),
              let access = session["accessToken"] as? String,
              let refresh = session["refreshToken"] as? String else {
            return completion(.failure(OAuthError.notSignedIn))
        }

        let expiresAt = (session["expiresAt"] as? NSNumber)?.doubleValue ?? 0
        if Date().timeIntervalSince1970 * 1000 < expiresAt { return completion(.success(access)) }

        var request = URLRequest(url: URL(string: "\(issuer)/protocol/openid-connect/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = formEncoded([
            "grant_type": "refresh_token", "client_id": clientID, "refresh_token": refresh
        ]).data(using: .utf8)

        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error { return completion(.failure(error)) }
            guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode), let data,
                  let tokens = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let refreshed = tokens["access_token"] as? String else {
                return completion(.failure(OAuthError.tokenExchange))
            }

            var updated = session
            updated["accessToken"] = refreshed
            updated["refreshToken"] = tokens["refresh_token"] as? String ?? refresh
            let expires = (tokens["expires_in"] as? NSNumber)?.doubleValue ?? 300
            updated["expiresAt"] = Date().timeIntervalSince1970 * 1000 + max(0, expires - 30) * 1000
            try? AppSessionStore.write(updated)

            completion(.success(refreshed))
        }.resume()
    }

    @objc private func confirmDeleteAccount() {
        let alert = UIAlertController(
            title: "Delete Account?",
            message: "This permanently deletes your Novel Tracker account and everything synced to it. The library saved in Safari on this device is not removed. This cannot be undone.",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Delete Account", style: .destructive) { [weak self] _ in
            self?.deleteAccount()
        })
        present(alert, animated: true)
    }

    private func deleteAccount() {
        deleteAccountButton.isEnabled = false
        refreshIOSView(message: "Deleting your account…")

        withAccessToken { [weak self] result in
            guard let self else { return }

            func finish(_ message: String) {
                DispatchQueue.main.async {
                    self.deleteAccountButton.isEnabled = true
                    self.refreshIOSView(message: message)
                }
            }

            guard case let .success(token) = result else {
                return finish("Could not delete your account. Please sign in again and retry.")
            }

            var request = URLRequest(url: URL(string: "\(apiBaseURL)/\(apiVersion)/account")!)
            request.httpMethod = "DELETE"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue(String(apiVersion.dropFirst()), forHTTPHeaderField: "X-Novel-Tracker-API-Version")
            request.setValue(
                Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
                forHTTPHeaderField: "X-Novel-Tracker-Client-Version"
            )
            request.setValue("safari-ios-app", forHTTPHeaderField: "X-Novel-Tracker-Client-Platform")

            URLSession.shared.dataTask(with: request) { _, response, error in
                if let error { return finish("Could not delete your account: \(error.localizedDescription)") }
                guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
                    return finish("Could not delete your account. Please try again.")
                }
                // The account is gone server-side; the local session must go
                // too, or the app would keep showing a signed-in state for it.
                try? AppSessionStore.clear()
                DispatchQueue.main.async {
                    self.deleteAccountButton.isEnabled = true
                    self.refreshIOSView(message: "Your account has been deleted.")
                }
            }.resume()
        }
    }
#endif

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
#if os(iOS)
        return view.window ?? UIWindow()
#else
        return view.window ?? NSWindow()
#endif
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
#if os(macOS)
        webView.evaluateJavaScript("show('mac')")
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { state, error in
            guard let state, error == nil else { return }
            DispatchQueue.main.async { webView.evaluateJavaScript("show('mac', \(state.isEnabled), true)") }
        }
#endif
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
#if os(macOS)
        guard message.body as? String == "open-preferences" else { return }
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
            if error == nil { DispatchQueue.main.async { NSApp.terminate(self) } }
        }
#endif
    }
}

private enum OAuthError: LocalizedError {
    case tokenExchange
    case notSignedIn

    var errorDescription: String? {
        switch self {
        case .tokenExchange: return "The authentication server rejected the token exchange."
        case .notSignedIn: return "You are not signed in."
        }
    }
}
private func randomValue(byteCount: Int) -> String { var bytes = [UInt8](repeating: 0, count: byteCount); _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes); return Data(bytes).base64URL }
private func formEncoded(_ values: [String: String]) -> String { var components = URLComponents(); components.queryItems = values.map(URLQueryItem.init); return components.percentEncodedQuery ?? "" }
private func decodeJWT(_ token: String) -> [String: Any] { let parts = token.split(separator: "."); guard parts.count > 1, let data = Data(base64URLEncoded: String(parts[1])), let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }; return value }
private extension Data {
    var base64URL: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    init?(base64URLEncoded value: String) { var input = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/"); input += String(repeating: "=", count: (4 - input.count % 4) % 4); self.init(base64Encoded: input) }
}
