import ImageIO
import SafariServices
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WidgetKit

/// Novel Tracker in the share menu. In Safari, iOS runs
/// share-page.js in the page first, so the title and chapter come filled in.
/// Other apps share only a link, which ChapterReader opens to fill them in.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let form = UIHostingController(rootView: ShareForm(
            load: { [weak self] in await self?.sharedChapter() },
            read: { [weak self] address in
                guard let self, let page = await ChapterReader().read(address, in: view) else { return nil }
                return Self.chapter(from: page)
            },
            close: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        ))
        addChild(form)
        form.view.frame = view.bounds
        form.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(form.view)
        form.didMove(toParent: self)
    }

    private func sharedChapter() async -> SharedChapter? {
        let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.propertyList.identifier) {
            let result = try? await provider.loadItem(forTypeIdentifier: UTType.propertyList.identifier) as? [String: Any]
            if let page = result?[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any], let chapter = Self.chapter(from: page) { return chapter }
        }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            guard let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                  ["http", "https"].contains(url.scheme ?? "") else { continue }
            return SharedChapter(lastReadChapterUrl: url.absoluteString, title: "", lastReadChapterLabel: "", titleTyped: true)
        }
        return nil
    }

    private static func chapter(from page: [String: Any]) -> SharedChapter? {
        guard let address = page["lastReadChapterUrl"] as? String, let scheme = URL(string: address)?.scheme,
              ["http", "https"].contains(scheme) else { return nil }
        let title = page["title"] as? String ?? ""
        return SharedChapter(
            lastReadChapterUrl: address,
            title: title,
            lastReadChapterLabel: page["lastReadChapterLabel"] as? String ?? "",
            novelHomeUrl: page["novelHomeUrl"] as? String,
            coverImageUrl: page["coverImageUrl"] as? String,
            isChapterPage: page["isChapterPage"] as? Bool,
            titleTyped: title.isEmpty
        )
    }
}

/// The colours of the extension's popup, so saving looks the same in both.
private enum Palette {
    static let paper = adaptive(0xF6F3EE, 0x10191D)
    static let sheet = adaptive(0xFFFDFA, 0x182429)
    static let ink = adaptive(0x15343B, 0xEBE6DE)
    static let muted = adaptive(0x58686A, 0xA3A8AD)
    static let line = adaptive(0xDDD4C7, 0x3A4046)
    static let copper = adaptive(0xAD472E, 0xF29874)
    static let onCopper = adaptive(0xFFFDFA, 0x10191D)
    static let auto = adaptive(0x2F6F4B, 0x86C7A0)
    static let autoSoft = adaptive(0xE3F0E7, 0x1D2C24)
    static let manual = adaptive(0x8A5A0C, 0xE3B660)
    static let manualSoft = adaptive(0xF8ECD3, 0x2F2718)

    private static func adaptive(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
        })
    }
}

private struct ShareForm: View {
    let load: () async -> SharedChapter?
    let read: (String) async -> SharedChapter?
    let close: () -> Void

    @State private var chapter: SharedChapter?
    @State private var cover: UIImage?
    @State private var loaded = false
    @State private var reading = false
    @State private var saved = false
    @State private var problem = ""
    @FocusState private var editingTitle: Bool
    @State private var extensionOn = ExtensionStateStore.isOn
    private let subject = (try? SharedSession.read())?["subject"] as? String ?? ""

    var body: some View {
        VStack(spacing: 0) {
            header
            content.frame(maxWidth: 520).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Palette.paper.ignoresSafeArea())
        .foregroundStyle(Palette.ink)
        .tint(Palette.copper)
        .animation(.easeOut(duration: 0.25), value: saved)
        .task {
            chapter = await load()
            if #available(iOS 26.2, *), let state = try? await SFSafariExtensionManager.stateOfExtension(withIdentifier: "app.noveltracker.extension.Extension") {
                extensionOn = state.isEnabled
            }
            loaded = true
            if !subject.isEmpty, let shared = chapter, shared.titleTyped {
                reading = true
                let page = await read(shared.lastReadChapterUrl)
                reading = false
                // Anything typed in the meantime stays.
                if !saved, title.isEmpty, label.isEmpty, let page { chapter = page } else { editingTitle = title.isEmpty }
            }
            cover = await Self.image(at: chapter?.coverImageUrl)
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text("NOVEL TRACKER").font(.caption2.weight(.bold)).tracking(1.4).foregroundStyle(Palette.copper)
                Text("Save your place").font(.custom("Georgia-Bold", size: 24, relativeTo: .title2))
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            Spacer()
            Button(action: close) {
                Image(systemName: "xmark").font(.subheadline.weight(.bold)).foregroundStyle(Palette.muted)
                    .frame(width: 44, height: 44)
                    .background(Palette.sheet, in: Circle())
                    .overlay(Circle().stroke(Palette.line))
            }
            .accessibilityLabel("Close")
        }
        .padding(.horizontal, 20)
        .padding(.top, 20)
        .padding(.bottom, 14)
    }

    @ViewBuilder private var content: some View {
        if !loaded {
            ProgressView()
        } else if subject.isEmpty {
            message("person.crop.circle", "Sign in first", "Sign in once in the Novel Tracker app.")
        } else if saved {
            confirmation
        } else if chapter != nil {
            form
        } else {
            message("link", "Nothing to save", "Share a chapter page or link.")
        }
    }

    private var form: some View {
        ScrollView {
            VStack(spacing: 18) {
                // Without a cover, the fields need the room above the keyboard.
                if chapter?.coverImageUrl?.isEmpty == false { book(width: 112) }
                HStack(spacing: 10) {
                    Label(site, systemImage: "globe").font(.footnote.weight(.medium)).foregroundStyle(Palette.muted)
                    Label(autoTracked ? "Auto" : "Manual", systemImage: trackingSymbol)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trackingColor)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(autoTracked ? Palette.autoSoft : Palette.manualSoft, in: Capsule())
                }
                VStack(alignment: .leading, spacing: 16) {
                    input("Novel title", "Add the title", \.title).focused($editingTitle)
                    input("Chapter", "Optional", \.lastReadChapterLabel)
                    if reading {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Finding the title…")
                        }
                        .font(.footnote).foregroundStyle(Palette.muted)
                    } else if chapter?.titleTyped == true {
                        Text("Novels you already have keep their title")
                            .font(.footnote).foregroundStyle(Palette.muted)
                    }
                }
                .padding(18)
                .background(Palette.sheet, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(Palette.line))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 4)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                // Down here so that the keyboard can't cover it.
                if siteSupported, !autoTracked {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Image(systemName: "puzzlepiece.extension.fill").foregroundStyle(Palette.copper)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Saves this chapter only").fontWeight(.semibold)
                            Text("For auto-update, enable the Safari extension")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(Palette.copper) }
                Button(action: save) {
                    buttonLabel("Save bookmark", "bookmark.fill", Palette.copper)
                }
                .disabled(title.isEmpty)
                .opacity(title.isEmpty ? 0.45 : 1)
                Text("Added when you next open the app").font(.caption).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(Palette.paper)
        }
    }

    private var confirmation: some View {
        VStack(spacing: 18) {
            book(width: 112).overlay(alignment: .bottomTrailing) {
                Image(systemName: "checkmark.circle.fill").font(.system(size: 38))
                    .symbolRenderingMode(.palette).foregroundStyle(Palette.sheet, trackingColor)
                    .offset(x: 14, y: 14)
            }
            VStack(spacing: 6) {
                Text(title).font(.custom("Georgia-Bold", size: 24, relativeTo: .title2))
                if !label.isEmpty { Text(label).font(.subheadline).foregroundStyle(Palette.muted) }
            }
            .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxHeight: .infinity)
        .safeAreaInset(edge: .bottom) {
            buttonLabel(autoTracked ? "Saved · Auto-tracked" : "Saved · Manual", trackingSymbol, trackingColor)
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
        }
    }

    private func buttonLabel(_ text: String, _ symbol: String, _ color: Color) -> some View {
        Label(text, systemImage: symbol).font(.headline).frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(Palette.onCopper)
            .background(color, in: RoundedRectangle(cornerRadius: 14))
    }

    private var siteSupported: Bool { URL(string: chapter?.lastReadChapterUrl ?? "").map(ChapterReader.supports) ?? false }
    private var autoTracked: Bool { extensionOn && siteSupported }
    private var trackingSymbol: String { autoTracked ? "arrow.triangle.2.circlepath" : "hand.tap" }
    private var trackingColor: Color { autoTracked ? Palette.auto : Palette.manual }

    private func message(_ symbol: String, _ heading: String, _ detail: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: symbol).font(.system(size: 44)).foregroundStyle(Palette.copper)
            Text(heading).font(.custom("Georgia-Bold", size: 22, relativeTo: .title2))
            Text(detail).font(.subheadline).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.center)
        .padding(32)
    }

    private func input(_ name: String, _ prompt: String, _ path: WritableKeyPath<SharedChapter, String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(name).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            TextField(name, text: field(path), prompt: Text(prompt), axis: .vertical)
                .font(.body.weight(.medium))
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .background(Palette.paper, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Palette.line))
        }
    }

    private func book(width: CGFloat) -> some View {
        Group {
            if let cover {
                Image(uiImage: cover).resizable().scaledToFill()
            } else {
                Palette.copper.overlay(Image(systemName: "book.closed.fill").font(.system(size: width / 3)).foregroundStyle(Palette.onCopper))
            }
        }
        .frame(width: width, height: width * 1.42)
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .shadow(color: .black.opacity(0.22), radius: 12, y: 7)
        .accessibilityHidden(true)
    }

    private var site: String {
        let host = URL(string: chapter?.lastReadChapterUrl ?? "")?.host ?? ""
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// Without cookies, and shrunk straight from a file: iOS ends share menu
    /// items that use much memory.
    private static func image(at address: String?) async -> UIImage? {
        guard let address, let url = URL(string: address), url.scheme == "https",
              let (file, _) = try? await URLSession(configuration: .ephemeral).download(from: url) else { return nil }
        defer { try? FileManager.default.removeItem(at: file) }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 640
        ]
        return CGImageSourceCreateWithURL(file as CFURL, nil)
            .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
            .map { UIImage(cgImage: $0) }
    }

    private var title: String { chapter?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    private var label: String { chapter?.lastReadChapterLabel.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }

    private func field(_ path: WritableKeyPath<SharedChapter, String>) -> Binding<String> {
        Binding(get: { chapter?[keyPath: path] ?? "" }, set: { chapter?[keyPath: path] = $0 })
    }

    private func save() {
        guard var chapter else { return }
        chapter.title = title
        chapter.lastReadChapterLabel = label
        let dates = ISO8601DateFormatter()
        dates.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        chapter.readAt = dates.string(from: Date())
        do {
            try SharedSave(subject: subject, chapter: chapter).store()
        } catch {
            problem = error.localizedDescription
            return
        }
        // The widget and the app's Last tracked card show it right away.
        let status = LastTrackedStore.validated([
            "title": String(title.prefix(300)), "chapterLabel": String(label.prefix(300)),
            "chapterUrl": chapter.lastReadChapterUrl, "source": "share", "at": chapter.readAt
        ])
        if let status, chapter.isChapterPage != false {
            try? LastTrackedStore.write(status)
            WidgetCenter.shared.reloadAllTimelines()
        }
        saved = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            close()
        }
    }
}
