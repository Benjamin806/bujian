#!/bin/zsh
set -eu
cd "${0:A:h}/.."
target="${1:-${BUJIAN_TARGET:-步间.app}}"
mkdir -p "$target/Contents/MacOS" "$target/Contents/Resources"
cp app/Info.plist "$target/Contents/"
mkdir -p .runtime
# Homebrew 升级 Node 会删掉带版本号的目录，改用不随版本变化的入口。
node_path="$(node -p 'process.execPath')"
stable_path="$(print -r -- "$node_path" | sed -E 's#/Cellar/([^/]+)/[^/]+/#/opt/\1/#')"
if [[ -x "$stable_path" ]]; then node_path="$stable_path"; fi
ln -sfn "$node_path" .runtime/node
flags=()
if [[ -e /Library/Developer/CommandLineTools/usr/include/swift/bridging.modulemap && -e /Library/Developer/CommandLineTools/usr/include/swift/module.modulemap ]]; then
  flags=(-vfsoverlay "$PWD/app/overlay.json" -Xcc -ivfsoverlay -Xcc "$PWD/app/overlay.json")
fi
swiftc "${flags[@]}" app/main.swift app/Office.swift app/History.swift -o "$target/Contents/MacOS/Bujian"
if [[ -e app/Bujian.icns ]]; then cp app/Bujian.icns "$target/Contents/Resources"; fi
codesign --force -s - "$target"
