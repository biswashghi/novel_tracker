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
        [.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline]
#else
        [.systemSmall, .systemMedium]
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
        ("The Lantern Road", "Chapter 42", "2 new"), ("Salt and Cinder", "Chapter 118", ""), ("A Quiet Ascension", "Chapter 7", "")
    ].map { title, chapter, fresh in
        ReadingItem(id: title, title: title, otherTitles: [], chapter: chapter, url: URL(string: "https://example.com")!, at: "", fresh: fresh)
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
#if os(iOS)
            case .accessoryInline: Text("\(first.title) · \(first.chapter)").widgetURL(link(first))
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
                Image(systemName: "bookmark.fill").foregroundStyle(copper)
                Spacer()
                badge(item)
            }
            .font(.caption)
            Spacer(minLength: 0)
            Text(item.title).font(.custom("Georgia-Bold", size: 17, relativeTo: .headline)).foregroundStyle(ink).lineLimit(3).minimumScaleFactor(0.85)
            Text(item.chapter).font(.caption).foregroundStyle(.secondary).lineLimit(2)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private func list(_ items: ArraySlice<ReadingItem>) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(items) { item in
                if item.id != items.first?.id { Divider() }
                Link(destination: link(item)) {
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.title).font(.custom("Georgia-Bold", size: 15, relativeTo: .subheadline)).foregroundStyle(ink).lineLimit(1)
                            Text(item.chapter).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        badge(item)
                        Image(systemName: "chevron.right").font(.caption2.bold()).foregroundStyle(copper)
                    }
                    .frame(maxHeight: .infinity)
                }
            }
        }
    }

    private func rectangle(_ item: ReadingItem) -> some View {
        VStack(alignment: .leading) {
            Label(item.fresh.isEmpty ? "Continue" : item.fresh, systemImage: "bookmark.fill").font(.caption2).widgetAccentable()
            Text(item.title).font(.headline).lineLimit(1)
            Text(item.chapter).font(.caption).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func message(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    @ViewBuilder private func badge(_ item: ReadingItem) -> some View {
        if !item.fresh.isEmpty { Text(item.fresh).font(.caption2.weight(.semibold)).foregroundStyle(copper).lineLimit(1) }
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
