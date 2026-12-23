#!/usr/bin/env bash
# Build dist/Redline-x86_64.AppImage. Needs python3 (with venv) and appimagetool on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m venv .venv
.venv/bin/pip install -q -r packaging/requirements.txt
.venv/bin/pyinstaller --noconfirm --clean --windowed --name redline --add-data "$PWD/web:web" \
  --distpath build/dist --workpath build/work --specpath build --paths . redline.py
app=build/AppDir
rm -rf build/AppDir
mkdir -p "$app/usr/bin" dist
cp -a build/dist/redline/. "$app/usr/bin/"
# These must come from the user's system, or they won't match its graphics driver.
find "$app/usr/bin" \( -name 'libgbm.so*' -o -name 'libdrm.so*' -o -name 'libEGL.so*' -o -name 'libGL.so*' -o -name 'libGLX.so*' \
  -o -name 'libGLdispatch.so*' -o -name 'libOpenGL.so*' -o -name 'libstdc++.so*' -o -name 'libgcc_s.so*' -o -name 'libX11.so*' -o -name 'libX11-xcb.so*' \
  -o -name 'libwayland-*.so*' -o -name 'libasound.so*' -o -name 'libfontconfig.so*' -o -name 'libfreetype.so*' -o -name 'libexpat.so*' -o -name 'libz.so*' \) -print -delete
cp packaging/redline.desktop "$app/"
cp web/icon.svg "$app/redline.svg"
cp packaging/icon.png "$app/.DirIcon"
cat > "$app/AppRun" <<'RUN'
#!/bin/sh
exec "$(dirname "$(readlink -f "$0")")/usr/bin/redline" "$@"
RUN
chmod +x "$app/AppRun"
ARCH=x86_64 appimagetool "$app" dist/Redline-x86_64.AppImage
