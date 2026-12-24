import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let tabs = UITabBarController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let window, let home = window.rootViewController else { return }
        let library = LibraryViewController()
        home.tabBarItem = UITabBarItem(title: "Home", image: UIImage(systemName: "house"), tag: 0)
        library.tabBarItem = UITabBarItem(title: "Library", image: UIImage(systemName: "books.vertical"), tag: 1)
        tabs.viewControllers = [home, library]
        tabs.view.tintColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 242/255, green: 152/255, blue: 116/255, alpha: 1) : AppTheme.copperDark }
        if AppAccount.shared.subject != nil { tabs.selectedViewController = library }
        tabs.view.backgroundColor = AppTheme.paper
        window.rootViewController = tabs
        open(options.urlContexts)
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { open(contexts) }

    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let link = contexts.first.flatMap({ AppLink($0.url) }) else { return }
        switch link {
        case .chapter(let url): UIApplication.shared.open(url)
        case .library: tabs.selectedIndex = 1
        case .signIn: tabs.selectedIndex = 0
        }
    }
}
