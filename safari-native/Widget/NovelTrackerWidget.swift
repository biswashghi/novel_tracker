import SwiftUI
import WidgetKit

@main
struct NovelTrackerWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ContinueReading", provider: Provider()) { ContinueReadingView(entry: $0) }
            .configurationDisplayName("Continue reading")
            .description("Go back to the chapter where you stopped.")
            .supportedFamilies(families)
    }

    private var families: [WidgetFamily] {
#if os(iOS)
        [.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline]
#else
        [.systemSmall, .systemMedium, .systemLarge]
#endif
    }
}

struct Entry: TimelineEntry {
    let date: Date
    /// `nil` when signed out.
    let items: [ReadingItem]?
}

struct Provider: TimelineProvider {
    private static let example = Entry(date: .now, items: [
        ("The Lantern Road", "Chapter 42", "2 new", 0), ("Salt and Cinder", "Chapter 118", "", 1),
        ("A Quiet Ascension", "Chapter 7", "", 3), ("Moth Hour", "Chapter 64", "1 new", 8)
    ].map { title, chapter, fresh, daysAgo in
        let at = Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(.now - daysAgo * 86400)
        return ReadingItem(id: title, title: title, otherTitles: [], chapter: chapter, url: URL(string: "https://example.com")!, at: at, fresh: fresh)
    })

    func placeholder(in context: Context) -> Entry { Self.example }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(context.isPreview ? Self.example : current())
    }

    /// The app and the extension reload the widget as reading changes; the
    /// hourly refresh only covers a reload the system held back.
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [current()], policy: .after(.now + 3600)))
    }

    private func current() -> Entry { Entry(date: .now, items: ReadingSnapshot.current()?.items) }
}

private struct ContinueReadingView: View {
    let entry: Entry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        content.containerBackground(for: .widget) { paper }
    }

    @ViewBuilder private var content: some View {
        if let items = entry.items, let first = items.first {
            switch family {
            case .systemMedium: list(items.prefix(3))
            case .systemLarge: list(items.prefix(4), large: true)
#if os(iOS)
            case .accessoryInline: Text("\(first.title) · \(first.chapter)").privacySensitive().widgetURL(link(first))
            case .accessoryRectangular: rectangle(first).widgetURL(link(first))
#endif
            default: single(first).widgetURL(link(first))
            }
        } else {
            message(entry.items == nil ? "Sign in to Novel Tracker to see your reading here." : "Save a chapter to see it here.")
                .widgetURL(URL(string: "noveltracker://library"))
        }
    }

    private func single(_ item: ReadingItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Image(systemName: "bookmark.fill").foregroundStyle(copper).widgetAccentable()
                Spacer()
                badge(item)
            }
            .font(.caption)
            Text(item.title).font(.custom("IowanOldStyle-Bold", size: 21, relativeTo: .title3)).foregroundStyle(ink).lineLimit(3).minimumScaleFactor(0.75).layoutPriority(1)
            Text(item.chapter).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
            if let lastRead = lastRead(item) { Text(lastRead).font(.caption).foregroundStyle(.secondary).lineLimit(1).layoutPriority(2) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
    }

    private func list(_ items: ArraySlice<ReadingItem>, large: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(items) { item in
                if item.id != items.first?.id { Divider() }
                Link(destination: link(item)) {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: large ? 4 : 1) {
                            Text(item.title).font(.custom("IowanOldStyle-Bold", size: large ? 18 : 15, relativeTo: .subheadline)).foregroundStyle(ink).lineLimit(large ? 2 : 1)
                            HStack(spacing: 0) {
                                Text(item.chapter)
                                // A long chapter name is cut short before the date is.
                                if let lastRead = lastRead(item) { Text(item.chapter.isEmpty ? lastRead : " · \(lastRead)").layoutPriority(1) }
                            }
                            .font(large ? .footnote : .caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        badge(item)
                        Image(systemName: "chevron.right").font(.caption2.bold()).foregroundStyle(copper).widgetAccentable()
                    }
                    .frame(maxHeight: large ? 84 : .infinity)
                }
            }
        }
        .frame(maxHeight: .infinity, alignment: large ? .top : .center)
        .privacySensitive()
    }

    private func rectangle(_ item: ReadingItem) -> some View {
        VStack(alignment: .leading) {
            Label(item.fresh.isEmpty ? "Continue" : item.fresh, systemImage: "bookmark.fill").font(.caption2).widgetAccentable()
            Text(item.title).font(.headline).lineLimit(1)
            Text(item.chapter).font(.caption).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .privacySensitive()
    }

    @ViewBuilder private func message(_ text: String) -> some View {
        switch family {
        case .systemSmall, .systemMedium, .systemLarge:
            let large = family == .systemLarge
            VStack(spacing: large ? 18 : 10) {
                Image(systemName: "book.fill").font(.system(size: large ? 72 : 38)).foregroundStyle(copper).widgetAccentable()
                Text(text).font(.custom("IowanOldStyle-Bold", size: large ? 22 : 15, relativeTo: .headline)).foregroundStyle(ink)
                    .multilineTextAlignment(.center).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        default:
            Text(text).font(.caption).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func badge(_ item: ReadingItem) -> some View {
        if !item.fresh.isEmpty { Text(item.fresh).font(.caption2.weight(.semibold)).foregroundStyle(copper).lineLimit(1).widgetAccentable() }
    }

    /// By day, because the widget may not be redrawn for an hour.
    private func lastRead(_ item: ReadingItem) -> String? {
        guard let at = ISO8601DateFormatter.javaScriptDate(item.at) else { return nil }
        let calendar = Calendar.current
        let day = calendar.startOfDay(for: at), today = calendar.startOfDay(for: entry.date)
        let days = max(0, calendar.dateComponents([.day], from: day, to: today).day ?? 0)
        let formatter = RelativeDateTimeFormatter()
        formatter.dateTimeStyle = .named
        return days < 7 ? formatter.localizedString(from: DateComponents(day: -days)) : formatter.localizedString(for: day, relativeTo: today)
    }

    private func link(_ item: ReadingItem) -> URL {
        var parts = URLComponents(string: "noveltracker://continue")!
        parts.queryItems = [URLQueryItem(name: "id", value: item.id)]
        return parts.url!
    }

    // The library page's paper-and-copper palette (src/tokens.css).
    private var paper: Color { scheme == .dark ? Color(red: 16/255, green: 25/255, blue: 29/255) : Color(red: 1, green: 253/255, blue: 250/255) }
    private var ink: Color { scheme == .dark ? Color(red: 235/255, green: 230/255, blue: 222/255) : Color(red: 21/255, green: 52/255, blue: 59/255) }
    private var copper: Color { scheme == .dark ? Color(red: 242/255, green: 152/255, blue: 116/255) : Color(red: 173/255, green: 71/255, blue: 46/255) }
}
