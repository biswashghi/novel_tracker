# Adds what Apple's converter doesn't generate to the Safari Xcode project:
# the native sources shared between targets, the widget for each platform, and
# the iPhone and iPad share menu item.
# Run by scripts/package-safari.sh.
require "fileutils"
require "xcodeproj"

project_dir, source_dir = ARGV
KEYCHAIN_GROUP = "$(AppIdentifierPrefix)app.noveltracker.shared"
WIDGET_BUNDLE_ID = "app.noveltracker.extension.Widget"
SHARE_BUNDLE_ID = "app.noveltracker.extension.Share"
# WidgetKit's current container and link APIs start here. The Mac app itself
# still runs on older versions, without the widget.
WIDGET_MINIMUM = { "iOS" => "17.0", "macOS" => "14.0" }.freeze

EVERYWHERE = %w[SharedStores.swift].freeze
APP_AND_EXTENSION = %w[NativeHTTP.swift].freeze
APP_AND_WIDGET = %w[ReadingSnapshot.swift].freeze
APP_WIDGET_AND_SHARE = %w[Theme.swift].freeze
IOS_APP_AND_SHARE = %w[SharedSaves.swift].freeze
APP_ONLY = %w[AppAccount.swift AppLink.swift LibraryHost.swift LibraryStore.swift LibraryViewController.swift SignInButtons.swift].freeze

project = Xcodeproj::Project.open(File.join(project_dir, "Novel Tracker.xcodeproj"))
target = ->(name) { project.targets.find { |item| item.name == name } or raise "Target not found: #{name}" }

native = project.main_group.new_group("Native", "Native")
FileUtils.mkdir_p(File.join(project_dir, "Native"))
source = lambda do |name|
  FileUtils.cp(File.join(source_dir, name), File.join(project_dir, "Native", File.basename(name)))
  native.files.find { |file| file.path == File.basename(name) } || native.new_file(File.basename(name))
end

plist = ->(body) { <<~PLIST }
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict>#{body}</dict></plist>
PLIST
write = ->(name, body) { File.write(File.join(project_dir, "Native", name), plist.call(body)) }
group = "<key>NovelTrackerKeychainAccessGroup</key><string>#{KEYCHAIN_GROUP}</string>"
write.call("Widget-Info.plist", <<~XML)
  <key>NSExtension</key><dict><key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string></dict>
  #{group}
XML
write.call("Share-Info.plist", <<~XML)
  <key>NSExtension</key><dict>
    <key>NSExtensionPointIdentifier</key><string>com.apple.share-services</string>
    <key>NSExtensionPrincipalClass</key><string>ShareViewController</string>
    <key>NSExtensionAttributes</key><dict>
      <key>NSExtensionJavaScriptPreprocessingFile</key><string>share-page</string>
      <key>NSExtensionActivationRule</key><dict>
        <key>NSExtensionActivationSupportsWebPageWithMaxCount</key><integer>1</integer>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key><integer>1</integer>
      </dict>
    </dict>
  </dict>
  #{group}
XML
write.call("Shared.entitlements", "<key>keychain-access-groups</key><array><string>#{KEYCHAIN_GROUP}</string></array>")

# Builds `target` into `app`, with the version, build number and signing of
# the finished Safari extension.
embed = lambda do |target, app, extension, settings|
  target.build_configurations.each do |configuration|
    from = extension.build_configurations.find { |item| item.name == configuration.name }.build_settings
    shared = from.slice("CODE_SIGN_STYLE", "DEVELOPMENT_TEAM", "MARKETING_VERSION", "CURRENT_PROJECT_VERSION", "SWIFT_VERSION",
                        "TARGETED_DEVICE_FAMILY", "ENABLE_APP_SANDBOX", "ENABLE_HARDENED_RUNTIME", "LD_RUNPATH_SEARCH_PATHS", "SKIP_INSTALL", "SDKROOT")
    configuration.build_settings.merge!(shared).merge!(
      "GENERATE_INFOPLIST_FILE" => "YES", "CODE_SIGN_ENTITLEMENTS" => "Native/Shared.entitlements"
    ).merge!(settings)
  end
  app.add_dependency(target)
  plugins = app.copy_files_build_phases.find { |phase| phase.symbol_dst_subfolder_spec == :plug_ins } or raise "No PlugIns phase in #{app.name}"
  plugins.add_file_reference(target.product_reference).settings = { "ATTRIBUTES" => ["RemoveHeadersOnCopy"] }
end
compile = ->(owner, names) { names.each { |name| owner.source_build_phase.add_file_reference(source.call(name)) } }

{ "iOS" => :ios, "macOS" => :osx }.each do |platform, sdk|
  app = target.call("Novel Tracker (#{platform})")
  extension = target.call("Novel Tracker Extension (#{platform})")
  compile.call(app, EVERYWHERE + APP_AND_EXTENSION + APP_AND_WIDGET + APP_WIDGET_AND_SHARE + APP_ONLY)
  compile.call(extension, EVERYWHERE + APP_AND_EXTENSION)

  widget = project.new_target(:app_extension, "Novel Tracker Widget (#{platform})", sdk, WIDGET_MINIMUM.fetch(platform))
  compile.call(widget, EVERYWHERE + APP_AND_WIDGET + APP_WIDGET_AND_SHARE + ["Widget/NovelTrackerWidget.swift"])
  embed.call(widget, app, extension,
             "PRODUCT_BUNDLE_IDENTIFIER" => WIDGET_BUNDLE_ID,
             "PRODUCT_NAME" => "Novel Tracker Widget",
             "INFOPLIST_KEY_CFBundleDisplayName" => "Novel Tracker",
             "INFOPLIST_FILE" => "Native/Widget-Info.plist")

  # Exporting a library writes to the file the reader picks.
  app.build_configurations.each { |item| item.build_settings["ENABLE_USER_SELECTED_FILES"] = "readwrite" } if platform == "macOS"
  next unless platform == "iOS"

  share = project.new_target(:app_extension, "Novel Tracker Share (iOS)", sdk, WIDGET_MINIMUM.fetch(platform))
  compile.call(app, IOS_APP_AND_SHARE)
  compile.call(share, EVERYWHERE + IOS_APP_AND_SHARE + APP_WIDGET_AND_SHARE + ["Share/ShareViewController.swift", "Share/ChapterReader.swift"])
  # Written by scripts/share-page.mjs during packaging.
  %w[share-page.js share-sites.json].each { |name| share.resources_build_phase.add_file_reference(native.new_file(name)) }
  embed.call(share, app, extension,
             "PRODUCT_BUNDLE_IDENTIFIER" => SHARE_BUNDLE_ID,
             "PRODUCT_NAME" => "Novel Tracker Share",
             "INFOPLIST_KEY_CFBundleDisplayName" => "Save to Novel Tracker",
             "INFOPLIST_FILE" => "Native/Share-Info.plist")
end

project.save
puts "Added the shared native sources, the widget targets and the share target"
