#!/bin/bash
# Builds Hospital-System-Setup.exe on Linux: bash windows/build.sh [folder for downloads]
# Needs: node, npm, curl, unzip, makensis (nsis), cabextract, rsvg-convert (librsvg2-bin)
set -euo pipefail
cd "$(dirname "$0")/.."
NODE=22.24.0 NODE_SUM=4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366
PG=16.16-1 PG_SUM=5c0d06f3d26a929ecb36dd931409f1e51a4181355794a259b90aae8bffc57a9f
# Where https://aka.ms/vs/17/release/vc_redist.x64.exe pointed in December 2026
VC=https://download.visualstudio.microsoft.com/download/pr/ced55bd0-7b56-4221-832d-ba87f2f40e8c/CC0FF0EB1DC3F5188AE6300FAEF32BF5BEEBA4BDD6E8E445A9184072096B713B/VC_redist.x64.exe
VC_SUM=cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b
VERSION=$(node -p 'require("./package.json").version') DL=$(realpath -m "${1:-dist-windows/downloads}") OUT=$PWD/dist-windows
mkdir -p "$DL" "$OUT"
WORK=$(mktemp -d); trap 'rm -r "$WORK"' EXIT
STAGE=$WORK/stage; mkdir -p "$STAGE/app" "$STAGE/licences"
get() { [ -s "$DL/$2" ] || { curl -fsSL -o "$DL/$2.part" "$1"; mv "$DL/$2.part" "$DL/$2"; }; [ -z "${3:-}" ] || echo "$3  $DL/$2" | sha256sum -c --quiet; }

echo "Downloads"
get "https://nodejs.org/dist/v$NODE/node-v$NODE-win-x64.zip" "node-$NODE.zip" $NODE_SUM
get "https://get.enterprisedb.com/postgresql/postgresql-$PG-windows-x64-binaries.zip" "postgresql-$PG.zip" $PG_SUM
get "$VC" vc_redist.exe $VC_SUM

echo "The app"
npx vite build >/dev/null
cp package.json package-lock.json "$STAGE/app/"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent --prefix "$STAGE/app"
cp -r server dist "$STAGE/app/"; mkdir "$STAGE/app/windows"; cp windows/*.ts "$STAGE/app/windows/"
find "$STAGE/app/node_modules" \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \) -delete
# Packages' own tests (one has a file name the installer builder cannot handle) and database add-ons the demo does not use
find "$STAGE/app/node_modules" -type d \( -name test -o -name tests -o -name benchmarks -o -name .github \) -prune -exec rm -r {} +
find "$STAGE/app/node_modules/@electric-sql/pglite/dist" -name '*.tar.gz' -delete

echo "Node.js and PostgreSQL"
unzip -q -j "$DL/node-$NODE.zip" '*/node.exe' -d "$STAGE"; unzip -q -p "$DL/node-$NODE.zip" '*/LICENSE' > "$STAGE/licences/node.txt"
unzip -q "$DL/postgresql-$PG.zip" 'pgsql/bin/*' 'pgsql/lib/*' 'pgsql/share/*' 'pgsql/*license*' -d "$WORK/full"
B=$WORK/full/pgsql P=$STAGE/pgsql; mkdir -p "$P/bin" "$P/lib" "$P/share/extension"
for f in postgres.exe initdb.exe pg_ctl.exe pg_dump.exe pg_restore.exe icudt67.dll icuin67.dll icuuc67.dll libcrypto-3-x64.dll libssl-3-x64.dll libiconv-2.dll libintl-9.dll liblz4.dll libpq.dll libxml2.dll libzstd.dll zlib1.dll; do cp "$B/bin/$f" "$P/bin/"; done
cp "$B"/lib/{plpgsql,dict_snowball}.dll "$P/lib/"
find "$B/share" -maxdepth 1 -type f -exec cp {} "$P/share/" \;
cp -r "$B"/share/{timezone,timezonesets,tsearch_data} "$P/share/"; cp "$B"/share/extension/plpgsql* "$P/share/extension/"
cp "$B/server_license.txt" "$STAGE/licences/postgresql.txt"; cp "$B/commandlinetools_3rd_party_licenses.txt" "$STAGE/licences/postgresql-parts.txt"

echo "Microsoft runtime, which a new computer may not have"
cabextract -q -d "$WORK/vc" "$DL/vc_redist.exe"
for c in "$WORK"/vc/a*; do cabextract -q -d "$WORK/vcdll" -F '*.dll_amd64' "$c" 2>/dev/null || true; done
for f in vcruntime140 vcruntime140_1 msvcp140; do cp "$WORK/vcdll/$f.dll_amd64" "$P/bin/$f.dll"; done

echo "Installer"
for s in 16 24 32 48 64 128 256; do rsvg-convert -w $s -h $s web/public/icon.svg -o "$WORK/i$s.png"; done
node windows/icon.mjs "$WORK/icon.ico" "$WORK"/i{16,24,32,48,64,128,256}.png; cp "$WORK/icon.ico" "$STAGE/"
for f in windows/*.cmd; do sed 's/\r*$/\r/' "$f" > "$STAGE/$(basename "$f")"; done
makensis -V2 -DVERSION="$VERSION" -DICON="$STAGE/icon.ico" -DOUT="$STAGE/Hospital System.exe" windows/open.nsi
[ -z "${KEEP_STAGE:-}" ] || { mkdir -p "$KEEP_STAGE"; cp -r "$STAGE/." "$KEEP_STAGE/"; }
makensis -V2 -DVERSION="$VERSION" -DSTAGE="$STAGE" -DSIDE="$WORK/side.bmp" -DOUT="$OUT/Hospital-System-Setup.exe" windows/installer.nsi
ls -l "$OUT/Hospital-System-Setup.exe"; sha256sum "$OUT/Hospital-System-Setup.exe"
