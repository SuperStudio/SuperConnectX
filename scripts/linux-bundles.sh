#!/bin/bash
# 只在一次性 Ubuntu 22.04 运行器执行。所有发行格式复用验收过的 deb 中的两个程序。
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]] || { echo '仅限 GitHub 临时运行器'; exit 1; }
version=$(node -p 'require("./package.json").version')
prefix="$PWD/native/desktop/target/distribution/SuperConnectX-v$version-linux-x64"
# Snapcraft 自身运行在 Snap 中，使用运行器临时目录，避免宿主 /tmp 与 Snap 私有目录不同。
root=$(mktemp -d "$RUNNER_TEMP/scx-bundle.XXXXXXXX")
image="$root/AppDir"
dpkg-deb -x "$prefix.deb" "$image"
cp apps/superconnectx/build/icon.png "$image/superconnectx.png"
touch "$image/usr/bin/superconnectx.portable"
cat > "$image/superconnectx.desktop" <<'DESKTOP'
[Desktop Entry]
Name=SuperConnectX
Type=Application
Categories=Utility;
Exec=superconnectx
Icon=superconnectx
Terminal=false
DESKTOP
ln -s usr/bin/superconnectx "$image/AppRun"
ln -s superconnectx.png "$image/.DirIcon"
# 固定 AppImageKit 运行时版本和摘要，校验通过才允许执行。
curl -fsSL --retry 3 https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 -o "$root/runtime"
echo "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  $root/runtime" | sha256sum -c -
mksquashfs "$image" "$root/data" -noappend -all-root -comp gzip -no-progress
cat "$root/runtime" "$root/data" > "$prefix.AppImage"
chmod +x "$prefix.AppImage"
(cd "$root" && "$prefix.AppImage" --appimage-extract >/dev/null)
test -x "$root/squashfs-root/AppRun"
# Snap 采用严格隔离，串口接口由用户按需连接，不在沙箱内启动提权脚本。
mkdir -p "$root/build/snap/gui" "$root/build/source/usr"
cp -R "$image/usr/bin" "$root/build/source/usr/"
cp "$image/superconnectx.png" "$root/build/snap/gui/"
sed 's|^Icon=.*|Icon=${SNAP}/meta/gui/superconnectx.png|' "$image/superconnectx.desktop" > "$root/build/snap/gui/superconnectx.desktop"
sed "s/@VERSION@/$version/" scripts/snapcraft.yaml > "$root/build/snap/snapcraft.yaml"
(cd "$root/build" && sudo snapcraft pack --destructive-mode --output "$prefix.snap")
unsquashfs -no-progress -d "$root/snap-root" "$prefix.snap" usr/bin meta/snap.yaml
for file in superconnectx cx; do
  for format in snap-root squashfs-root; do
    test -x "$root/$format/usr/bin/$file"
    cmp "$image/usr/bin/$file" "$root/$format/usr/bin/$file"
  done
done
