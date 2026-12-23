# Adds what Apple's converter doesn't generate to the Safari Xcode project:
# the native sources shared between targets, and the widget for each platform.
# Run by scripts/package-safari.sh.
require "fileutils"
require "xcodeproj"

project_dir, source_dir = ARGV
KEYCHAIN_GROUP = "$(AppIdentifierPrefix)app.noveltracker.shared"
WIDGET_BUNDLE_ID = "app.noveltracker.extension.Widget"
# WidgetKit's current container and link APIs start here. The Mac app itself
# still runs on older versions, without the widget.
WIDGET_MINIMUM = { "iOS" => "17.0", "macOS" => "14.0" }.freeze

EVERYWHERE = %w[SharedStores.swift].freeze
APP_AND_EXTENSION = %w[NativeHTTP.swift].freeze
APP_AND_WIDGET = %w[ReadingSnapshot.swift].freeze
APP_ONLY = %w[AppAccount.swift AppLink.swift LibraryHost.swift LibraryStore.swift LibraryViewController.swift].freeze

project = Xcodeproj::Project.open(File.join(project_dir, "Novel Tracker.xcodeproj"))
target = ->(name) { project.targets.find { |item| item.name == name } or raise "Target not found: #{name}" }

native = project.main_group.new_group("Native", "Native")
FileUtils.mkdir_p(File.join(project_dir, "Native"))
source = lambda do |name|
  FileUtils.cp(File.join(source_dir, name), File.join(project_dir, "Native", File.basename(name)))
  native.files.find { |file| file.path == File.basename(name) } || native.new_file(File.basename(name))
end

File.write(File.join(project_dir, "Native/Widget-Info.plist"), <<~PLIST)
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict>
    <key>NSExtension</key><dict><key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string></dict>
    <key>NovelTrackerKeychainAccessGroup</key><string>#{KEYCHAIN_GROUP}</string>
  </dict></plist>
PLIST
File.write(File.join(project_dir, "Native/Widget.entitlements"), <<~PLIST)
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict><key>keychain-access-groups</key><array><string>#{KEYCHAIN_GROUP}</string></array></dict></plist>
PLIST

{ "iOS" => :ios, "macOS" => :osx }.each do |platform, sdk|
  app = target.call("Novel Tracker (#{platform})")
  extension = target.call("Novel Tracker Extension (#{platform})")
  widget = project.new_target(:app_extension, "Novel Tracker Widget (#{platform})", sdk, WIDGET_MINIMUM.fetch(platform))

  { app => EVERYWHERE + APP_AND_EXTENSION + APP_AND_WIDGET + APP_ONLY,
    extension => EVERYWHERE + APP_AND_EXTENSION,
    widget => EVERYWHERE + APP_AND_WIDGET + ["Widget/NovelTrackerWidget.swift"] }.each do |owner, names|
    names.each { |name| owner.source_build_phase.add_file_reference(source.call(name)) }
  end

  widget.build_configurations.each do |configuration|
    from = extension.build_configurations.find { |item| item.name == configuration.name }.build_settings
    shared = from.slice("CODE_SIGN_STYLE", "DEVELOPMENT_TEAM", "MARKETING_VERSION", "CURRENT_PROJECT_VERSION", "SWIFT_VERSION",
                        "TARGETED_DEVICE_FAMILY", "ENABLE_APP_SANDBOX", "ENABLE_HARDENED_RUNTIME", "LD_RUNPATH_SEARCH_PATHS", "SKIP_INSTALL", "SDKROOT")
    configuration.build_settings.merge!(shared).merge!(
      "PRODUCT_BUNDLE_IDENTIFIER" => WIDGET_BUNDLE_ID,
      "PRODUCT_NAME" => "Novel Tracker Widget",
      "INFOPLIST_KEY_CFBundleDisplayName" => "Novel Tracker",
      "GENERATE_INFOPLIST_FILE" => "YES",
      "INFOPLIST_FILE" => "Native/Widget-Info.plist",
      "CODE_SIGN_ENTITLEMENTS" => "Native/Widget.entitlements"
    )
  end

  # Exporting a library writes to the file the reader picks.
  app.build_configurations.each { |item| item.build_settings["ENABLE_USER_SELECTED_FILES"] = "readwrite" } if platform == "macOS"

  app.add_dependency(widget)
  plugins = app.copy_files_build_phases.find { |phase| phase.symbol_dst_subfolder_spec == :plug_ins } or raise "No PlugIns phase in #{app.name}"
  plugins.add_file_reference(widget.product_reference).settings = { "ATTRIBUTES" => ["RemoveHeadersOnCopy"] }
end

project.save
puts "Added the shared native sources and the widget targets"
