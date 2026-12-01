cask "zukai" do
  version "0.2.0"
  sha256 "7c398acba12cc43d4d1aecbb8f8e362336401bc8ff7b45a7851e03cbe7c3fc00"

  url "https://github.com/peota/zukai/releases/download/v#{version}/Zukai_#{version}_universal.dmg"
  name "Zukai"
  desc "Local-first workspace for notes, code, sketches and CSV tables"
  homepage "https://github.com/peota/zukai"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true

  app "Zukai.app"

  zap trash: [
    "~/Library/Application Support/io.github.peota.zukai",
    "~/Library/Caches/io.github.peota.zukai",
    "~/Library/Preferences/io.github.peota.zukai.plist",
    "~/Library/Saved Application State/io.github.peota.zukai.savedState",
    "~/Library/WebKit/io.github.peota.zukai",
  ]

  caveats <<~EOS
    Zukai isn't code-signed yet. The first time you open it, right-click
    Zukai.app and choose Open.
  EOS
end
