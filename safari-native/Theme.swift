import SwiftUI

/// The colours of src/tokens.css under the same names, and its heading font.
/// Shared by the app, the widget and the share menu.
enum Theme {
    static let paper = ThemeColor(light: 0xF6F3EE, dark: 0x10191D)
    static let sheet = ThemeColor(light: 0xFFFDFA, dark: 0x182429)
    static let ink = ThemeColor(light: 0x15343B, dark: 0xEBE6DE)
    static let muted = ThemeColor(light: 0x58686A, dark: 0xA3A8AD)
    static let line = ThemeColor(light: 0xE8E2D8, dark: 0x2A2F34)
    static let lineStrong = ThemeColor(light: 0xD6CDBF, dark: 0x3A4046)
    static let copper = ThemeColor(light: 0xAD472E, dark: 0xF29874)
    static let copperInk = ThemeColor(light: 0x8C3823, dark: 0xFFBA97)
    static let onFill = ThemeColor(light: 0xFFFFFF, dark: 0x10191D)
    static let ok = ThemeColor(light: 0x2F6F4B, dark: 0x86C7A0)
    static let okSoft = ThemeColor(light: 0xE3F0E7, dark: 0x1D2C24)
    static let warn = ThemeColor(light: 0x8A5A0C, dark: 0xE3B660)
    static let warnSoft = ThemeColor(light: 0xF8ECD3, dark: 0x2F2718)
    static let danger = ThemeColor(light: 0xA8403A, dark: 0xEC8A80)

    private static let headingFont = "IowanOldStyle-Bold"

    static func heading(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        .custom(headingFont, size: size, relativeTo: style)
    }

#if os(iOS)
    static func uiHeading(_ size: CGFloat, relativeTo style: UIFont.TextStyle) -> UIFont {
        UIFontMetrics(forTextStyle: style).scaledFont(for: UIFont(name: headingFont, size: size) ?? .preferredFont(forTextStyle: style))
    }
#endif
}

struct ThemeColor {
    let light: Int
    let dark: Int

    func color(in scheme: ColorScheme) -> Color {
        let (red, green, blue) = Self.parts(scheme == .dark ? dark : light)
        return Color(red: red, green: green, blue: blue)
    }

#if os(iOS)
    /// Follows light and dark mode.
    var color: Color { Color(uiColor: uiColor) }

    var uiColor: UIColor {
        UIColor { traits in
            let (red, green, blue) = Self.parts(traits.userInterfaceStyle == .dark ? dark : light)
            return UIColor(red: red, green: green, blue: blue, alpha: 1)
        }
    }
#else
    /// Follows light and dark mode.
    var color: Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            let (red, green, blue) = Self.parts(isDark ? dark : light)
            return NSColor(srgbRed: red, green: green, blue: blue, alpha: 1)
        })
    }
#endif

    private static func parts(_ hex: Int) -> (CGFloat, CGFloat, CGFloat) {
        (CGFloat(hex >> 16 & 255) / 255, CGFloat(hex >> 8 & 255) / 255, CGFloat(hex & 255) / 255)
    }
}
