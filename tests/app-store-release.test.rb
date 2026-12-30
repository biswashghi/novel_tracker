require "minitest/autorun"
require_relative "../safari-app/fastlane/app_store_release"

class AppStoreReleaseTest < Minitest::Test
  Version = Struct.new(:app_version_state, :locales) do
    def get_app_store_version_localizations
      locales.map { |locale| Struct.new(:locale).new(locale) }
    end
  end

  class FakeApp
    attr_reader :primary_locale, :queries

    def initialize(versions: [], latest: nil, primary_locale: "en-US")
      @versions = versions
      @latest = latest
      @primary_locale = primary_locale
      @queries = []
    end

    def get_app_store_versions(filter:)
      @queries << filter
      @versions
    end

    def get_latest_app_store_version(platform:)
      @queries << { latest: platform }
      @latest
    end
  end

  {
    true => %w[WAITING_FOR_REVIEW IN_REVIEW PENDING_DEVELOPER_RELEASE READY_FOR_DISTRIBUTION],
    false => %w[PREPARE_FOR_SUBMISSION REJECTED DEVELOPER_REJECTED METADATA_REJECTED INVALID_BINARY]
  }.each do |submitted, states|
    states.product(%w[IOS MAC_OS]).each do |state, platform|
      define_method("test_submission_#{platform}_#{state}") do
        version = Version.new(state, [])
        app = FakeApp.new(versions: [version])
        result = AppStoreRelease.submitted_version(app, platform, "1.2.0")
        submitted ? assert_same(version, result) : assert_nil(result)
      end
    end
  end

  def test_missing_version_can_be_submitted
    assert_nil AppStoreRelease.submitted_version(FakeApp.new, "IOS", "1.2.0")
  end

  def test_the_lookup_is_for_this_version_on_this_platform
    app = FakeApp.new
    AppStoreRelease.submitted_version(app, "MAC_OS", "1.2.0")
    assert_equal [{ versionString: "1.2.0", platform: "MAC_OS" }], app.queries
  end

  def test_notes_go_to_every_language_the_listing_has
    app = FakeApp.new(latest: Version.new("READY_FOR_DISTRIBUTION", %w[en-US ja en-US]))
    languages = AppStoreRelease.listing_languages(app, "IOS")
    assert_equal %w[en-US ja], languages
    assert_equal({ "en-US" => "Notes", "ja" => "Notes" }, AppStoreRelease.release_notes(languages, "Notes"))
    refute_includes AppStoreRelease.release_notes(languages, "Notes").keys, "default"
  end

  def test_a_listing_without_versions_falls_back_to_its_primary_language
    assert_equal ["en-GB"], AppStoreRelease.listing_languages(FakeApp.new(primary_locale: "en-GB"), "MAC_OS")
    empty = FakeApp.new(latest: Version.new("PREPARE_FOR_SUBMISSION", []), primary_locale: "en-US")
    assert_equal ["en-US"], AppStoreRelease.listing_languages(empty, "IOS")
  end
end

class ListingScreenshotsTest < Minitest::Test
  def test_fastlane_recognizes_one_ordered_duo_set
    require "fastlane"
    require "deliver/app_screenshot"
    root = File.expand_path("../store-assets/app-store", __dir__)
    sources = %w[ios ipad duo-outer duo-inner].map { |folder| File.join(root, folder) }
    staging = AppStoreRelease.stage_screenshots("en-US", sources)
    images = Dir.glob(File.join(staging, "en-US", "*.jpg")).sort
    assert_equal 26, images.size
    phones = images.select { |file| Deliver::AppScreenshot.calculate_display_type(file) == "APP_IPHONE_65" }
    assert_equal 8, phones.size
    assert_equal %w[ios-01-save.jpg ios-02-resume.jpg ios-03-updates.jpg], phones.first(3).map { |file| File.basename(file) }
    duo = images.select { |file| Deliver::AppScreenshot.calculate_display_type(file) == "APP_IPHONE_DUO" }
    assert_equal 10, duo.size
    assert_equal 5, duo.count { |file| file.include?("duo-outer") }
    assert_equal 5, duo.count { |file| file.include?("duo-inner") }
    assert_match(/outer-01-library/, duo.first)
    assert_match(/inner-01-library/, duo[1])
  ensure
    FileUtils.remove_entry(staging) if staging
  end
end
