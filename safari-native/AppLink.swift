import Foundation

/// The app's `noveltracker://` links: widget taps, and "Sign in with the app"
/// on the library page in Safari.
enum AppLink {
    case chapter(URL)
    case library
    case signIn

    init?(_ url: URL) {
        guard url.scheme == "noveltracker" else { return nil }
        switch url.host {
        case "continue":
            // Only a chapter from the reader's own list: any app can open this link.
            let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "id" }?.value
            let item = ReadingSnapshot.current()?.items.first { $0.id == id }
            guard let item, ["http", "https"].contains(item.url.scheme ?? "") else { self = .library; return }
            self = .chapter(item.url)
        case "library": self = .library
        case "sign-in": self = .signIn
        default: return nil
        }
    }
}
