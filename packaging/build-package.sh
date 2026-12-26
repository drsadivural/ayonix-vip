#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────
# Ayonix FRS: the install package for a customer's own server, for Ubuntu
# and for Windows (WSL), without the source code.
#
# Run it on an x86-64 Linux machine with Docker (the AyonixFRS WSL distro of
# a build PC will do), from a clean checkout of this repository:
#
#   sudo packaging/build-package.sh --version 1.2.0 \
#       --engine /opt/ayonix-frs/models/ayonix_frs_1n [--out /root/packages]
#
# What a customer gets, and how it is made:
#   console     the web app, built and minified (deploy/tencent/web.Dockerfile)
#   functions   each edge function bundled into one minified JavaScript file
#               with everything it imports (deno bundle); no TypeScript
#   relay, installer
#               the same, one file each
#   engine      the server image (docker/Dockerfile.offline) with its Python
#               compiled: the licence check to machine code (Cython), the rest
#               to bytecode only; no .py files
#   strict      this build takes only a licence made for the customer's
#               machine, gives no free test, and its licence key cannot be
#               replaced (supabase/functions/_shared/edition.ts,
#               inference-server/app/edition.py, written here)
#   images      ours and the Supabase services', saved, so the install needs
#               no registry (docker save), their layers recompressed with
#               zstd (repack-images.py): a third smaller, the same images
#   the Ayonix FRS engine package (--engine), the installers for Ubuntu and
#   Windows (packaging/linux, packaging/windows, deploy/windows) and the
#   user manual (docs/customer)
#
# Options:
#   --version V     the package's version (default: the date, YYYY.MM.DD)
#   --engine PATH   the Ayonix FRS 1:N engine for Linux x86-64: its folder
#                   (as installed, with SHA256SUMS) or its .tar.gz. Without it
#                   the package has no engine and the customer installs one.
#   --arcface DIR   also ship the ArcFace models (det_10g.onnx, w600k_r50.onnx).
#                   InsightFace licenses them for non-commercial research only:
#                   left out unless given. Encrypted into one models.AyonixMLW
#                   when a model root is set (see --keys / --model-root), else
#                   shipped in the clear.
#   --keys FILE     the signing key file (default ~/.ayonix-license-keys.json or
#                   AYONIX_LICENSE_KEYS); its modelRoot encrypts the models and
#                   signs the container. Make one once: pack-models.py --keygen-root
#   --model-root H  the 32-byte model root as hex, instead of the keys file's
#   --arcface-pack F  a models.AyonixMLW already packed and signed on another
#                   machine (so the signing key stays off this build host);
#                   needs --model-root to embed in the engine. Overrides --arcface.
#   --plain-models  ship the models in the clear even when a root is set
#   --manual-pdf F  the user manual as a PDF, to ship beside its HTML (default:
#                   printed here from the HTML by Chromium, in a container)
#   --out DIR       where the package goes (default: ./dist-package)
#   --zstd-level N  how hard the images' layers are compressed, 1-19 (default 19)
#   --no-exe        no Windows setup program
#   --keep          keep the work folder
#
# The package is a folder, ayonix-frs-<version>/, two archives of it (.tar.gz
# for Linux, .zip for Windows when zip is installed) and the Windows setup
# program, AyonixFRS-Setup-<version>.exe (packaging/windows/setup.nsi, built
# with NSIS in a container; it holds the whole package).
# ──────────────────────────────────────────────────────────────
set -euo pipefail

say() { printf '%s\n' "$*"; }
step() { printf '\n── %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
VERSION="$(date -u +%Y.%m.%d)"
ENGINE_FROM=""
ARCFACE_FROM=""
ARCFACE_PACK=""
MANUAL_PDF=""
OUT="$PWD/dist-package"
KEEP=""
ZSTD_LEVEL=19
EXE=1
KEYS="${AYONIX_LICENSE_KEYS:-${HOME:-/root}/.ayonix-license-keys.json}"
MODEL_ROOT=""
PLAIN_MODELS=""
DENO_IMAGE="denoland/deno:alpine-2.5.6"

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="$2"; shift 2;;
    --engine) ENGINE_FROM="$2"; shift 2;;
    --arcface) ARCFACE_FROM="$2"; shift 2;;
    --arcface-pack) ARCFACE_PACK="$2"; shift 2;;
    --manual-pdf) MANUAL_PDF="$2"; shift 2;;
    --out) OUT="$2"; shift 2;;
    --zstd-level) ZSTD_LEVEL="$2"; shift 2;;
    --keys) KEYS="$2"; shift 2;;
    --model-root) MODEL_ROOT="$2"; shift 2;;
    --plain-models) PLAIN_MODELS=1; shift;;
    --no-exe) EXE=""; shift;;
    --keep) KEEP=1; shift;;
    -h|--help) sed -n '2,52p' "$0"; exit 0;;
    *) die "unknown option $1 (--help)";;
  esac
done
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z.-]*$ ]] || die "--version: letters, digits, dots and dashes only"
[[ "$ZSTD_LEVEL" =~ ^([1-9]|1[0-9])$ ]] || die "--zstd-level: 1 to 19"
for tool in docker tar gzip sha256sum python3; do command -v "$tool" >/dev/null || die "$tool is needed"; done
docker info >/dev/null 2>&1 || die "Docker is not running (or this user may not use it: sudo)"
[ "$(uname -m)" = x86_64 ] || die "build on an x86-64 machine: the engine and the customers' servers are x86-64"

SHA="$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || cat "$REPO/.package-commit" 2>/dev/null || echo unknown)"
TAG="pkg-${VERSION}"
NAME="ayonix-frs-${VERSION}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ayonix-pkg.XXXXXX")"
trap '[ -n "$KEEP" ] && say "work folder kept: $WORK" || rm -rf "$WORK"' EXIT
PKG="$OUT/$NAME"
[ ! -e "$PKG" ] || die "$PKG exists already: remove it, or give another --version"
say "Ayonix FRS $VERSION (commit $SHA), images tagged $TAG"

# ── 1. The source, as a customer build ─────────────────────
step "Staging the source (strict licence)"
SRC="$WORK/src"
mkdir -p "$SRC"
if git -C "$REPO" rev-parse HEAD >/dev/null 2>&1; then
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || say "warning: the checkout has uncommitted changes; they are packaged too"
  # Everything tracked, as it is in the working tree.
  (cd "$REPO" && git ls-files -z | tar --null -T - -cf -) | tar -xf - -C "$SRC"
else
  (cd "$REPO" && tar --exclude=./node_modules --exclude=./dist --exclude=./dist-package -cf - .) | tar -xf - -C "$SRC"
fi
BUILT_AT="$(date -u +%s)"
cat > "$SRC/supabase/functions/_shared/edition.ts" <<EOF
/** A customer build (packaging/build-package.sh, $VERSION): see the repository's copy. */
export const STRICT_LICENCE = true;
EOF
cat > "$SRC/inference-server/app/edition.py" <<EOF
"""A customer build (packaging/build-package.sh, $VERSION): see the repository's copy."""
STRICT = True
BUILD_TIME = ${BUILT_AT}.0
EOF

# The model root for the encrypted container (models.AyonixMLW). Resolved from
# --model-root, else AYONIX_MODEL_ROOT, else the keys file's modelRoot. When it
# and a signing key are both present (and --plain-models is not given), the
# engine's model files are packed and the root is injected into the engine
# image (compiled to machine code with the licence, so it is not readable).
ENCRYPT_MODELS=""
if [ -z "$PLAIN_MODELS" ]; then
  # --model-root overrides; otherwise an inherited AYONIX_MODEL_ROOT is used
  # (so a build host can pass the root by environment, not on the command line).
  [ -n "$MODEL_ROOT" ] && export AYONIX_MODEL_ROOT="$MODEL_ROOT"
  MODEL_ROOT_HEX="$(python3 - "$KEYS" <<'PY' 2>/dev/null || true
import json, os, sys
root = os.environ.get("AYONIX_MODEL_ROOT", "").strip()
if not root:
    try:
        root = (json.load(open(sys.argv[1])).get("modelRoot") or "").strip()
    except Exception:
        root = ""
raw = None
try:
    raw = bytes.fromhex(root) if root else None
except Exception:
    raw = None
print(raw.hex() if raw and len(raw) == 32 else "")
PY
)"
  # A pre-signed container (--arcface-pack) needs only the root to inject into
  # the engine image; on-host packing also needs the signing key. The signing
  # key never has to be on this build host when a container is signed elsewhere.
  if [ -n "$MODEL_ROOT_HEX" ] && { [ -n "$ARCFACE_PACK" ] || [ -f "$KEYS" ]; }; then
    ENCRYPT_MODELS=1
    printf '"""Build-injected vendor model root (packaging/build-package.sh, %s)."""\nROOT_HEX = "%s"\n' "$VERSION" "$MODEL_ROOT_HEX" \
      > "$SRC/inference-server/app/modelbox_root.py"
    say "model container: on (the engine image embeds the vendor root, compiled)"
  elif [ -n "$ARCFACE_PACK" ]; then
    die "--arcface-pack needs --model-root <hex> (the root the container was packed with), to embed in the engine"
  else
    say "model container: off (no model root in $KEYS or --model-root; shipping models in the clear). Run: python3 packaging/pack-models.py --keygen-root"
  fi
fi

# ── 2. The images ──────────────────────────────────────────
step "Building ayonix-frs/server:$TAG (engine, compiled) and ayonix-frs/web:$TAG (console)"
# Quiet, but a failed build shows its end.
build_image() {
  local log="$WORK/build-$1.log"
  shift
  docker build --progress=plain "$@" > "$log" 2>&1 && return 0
  tail -n 40 "$log" >&2
  die "the image build failed (its last lines are above)"
}
build_image server-src -f "$SRC/docker/Dockerfile.offline" -t "ayonix-frs/server-src:$TAG" "$SRC"
build_image server -f "$HERE/server.Dockerfile" --build-arg "BASE=ayonix-frs/server-src:$TAG" -t "ayonix-frs/server:$TAG" "$HERE"
build_image web -f "$SRC/deploy/tencent/web.Dockerfile" -t "ayonix-frs/web:$TAG" "$SRC"
docker image rm "ayonix-frs/server-src:$TAG" >/dev/null 2>&1 || true
# No source in the engine: not one .py file of ours.
left="$(docker run --rm --entrypoint sh "ayonix-frs/server:$TAG" -c 'find /app -name "*.py" | head -5')"
[ -z "$left" ] || die "the engine image still has Python source: $left"
docker run --rm --entrypoint python3 "ayonix-frs/server:$TAG" -c \
  "import app.main, app.licence, app.edition as e; assert e.STRICT; assert app.licence.__file__.endswith('.so'), app.licence.__file__" \
  || die "the compiled engine does not start"
say "engine: compiled, strict licence"

# ── 3. The functions, the relay and the installer: one file each ──
step "Bundling the functions, the relay and the installer"
STAGE="$WORK/server"
mkdir -p "$STAGE"/{bin,functions,migrations,relay,installer,supabase}
FN_SRC="$WORK/fnsrc"
mkdir -p "$FN_SRC"
# The runtime's router (main) and the repository's functions, as deploy.sh lays them out.
cp -R "$SRC/deploy/tencent/supabase/functions/." "$FN_SRC/"
cp -R "$SRC/supabase/functions/." "$FN_SRC/"
mkdir -p "$WORK/relay-src" "$WORK/installer-src"
cp "$SRC/deploy/tencent/relay/main.ts" "$SRC/deploy/tencent/relay/relay.ts" "$WORK/relay-src/"
cp "$SRC/deploy/tencent/installer/main.ts" "$SRC/deploy/tencent/installer/installer.ts" "$SRC/deploy/tencent/installer/https.ts" "$WORK/installer-src/"
deno_bundle() {
  # deno_bundle <input under $WORK> <output under $WORK> [extra flags]
  local input="$1" output="$2"
  shift 2
  docker run --rm --user "$(id -u):$(id -g)" -v "$WORK:/w" -w /w -e DENO_DIR=/w/.deno "$DENO_IMAGE" \
    deno bundle --quiet --no-lock --no-config --minify --platform deno "$@" "/w/$input" -o "/w/$output"
}
# A bundle of npm code (CommonJS) finds what it requires this way.
NODE_SHIM='import { createRequire as __ayxRequire } from "node:module";
globalThis.require ??= __ayxRequire(import.meta.url);
globalThis.__filename ??= new URL(import.meta.url).pathname;
globalThis.__dirname ??= new URL(".", import.meta.url).pathname;'
banner() { printf '// Ayonix FRS %s (%s). Built for one customer server; see the licence terms.\n' "$VERSION" "$SHA"; }
count=0
for dir in "$FN_SRC"/*/; do
  name="$(basename "$dir")"
  [ "$name" = _shared ] && continue
  [ -f "$dir/index.ts" ] || continue
  mkdir -p "$STAGE/functions/$name"
  deno_bundle "fnsrc/$name/index.ts" "out/functions/$name.js"
  { banner; cat "$WORK/out/functions/$name.js"; } > "$STAGE/functions/$name/index.js"
  # The runtime starts a function from its index.ts: one line, the bundle.
  printf 'import "./index.js";\n' > "$STAGE/functions/$name/index.ts"
  count=$((count + 1))
done
# The router's event worker.
if [ -f "$FN_SRC/main/events/index.ts" ]; then
  mkdir -p "$STAGE/functions/main/events"
  deno_bundle "fnsrc/main/events/index.ts" "out/functions/main-events.js"
  { banner; cat "$WORK/out/functions/main-events.js"; } > "$STAGE/functions/main/events/index.js"
  printf 'import "./index.js";\n' > "$STAGE/functions/main/events/index.ts"
fi
[ -f "$FN_SRC/deno.jsonc" ] && cp "$FN_SRC/deno.jsonc" "$STAGE/functions/"
deno_bundle "relay-src/main.ts" "out/relay.js"
{ banner; cat "$WORK/out/relay.js"; } > "$STAGE/relay/main.js"
printf 'import "./main.js";\n' > "$STAGE/relay/main.ts"
deno_bundle "installer-src/main.ts" "out/installer.js" --external '*.node'
{ banner; printf '%s\n' "$NODE_SHIM"; cat "$WORK/out/installer.js"; } > "$STAGE/installer/main.js"
printf 'import "./main.js";\n' > "$STAGE/installer/main.ts"
# Nothing of ours in TypeScript is left: the index.ts files are one import each.
if grep -rlE '^(export |interface |type )' --include='*.ts' "$STAGE" >/dev/null; then
  die "TypeScript source left in the package: $(grep -rlE '^(export |interface |type )' --include='*.ts' "$STAGE" | head -3)"
fi
say "$count functions, the router, the relay and the installer: one minified file each"

# ── 4. The server's own files ──────────────────────────────
step "Staging the server's files"
cp "$SRC/deploy/tencent/compose.yml" "$STAGE/compose.yml"
cp "$SRC/deploy/tencent/server.sh" "$STAGE/bin/server.sh"
chmod 755 "$STAGE/bin/server.sh"
cp -R "$SRC/deploy/tencent/supabase/." "$STAGE/supabase/"
rm -rf "$STAGE/supabase/functions"
cp "$SRC"/supabase/migrations/*.sql "$STAGE/migrations/"
# The functions that check their callers themselves (verify_jwt = false), as deploy.sh reads them.
awk '/^\[functions\./{n=$0; sub(/^\[functions\./,"",n); sub(/\].*/,"",n); next} /^\[/{n=""} n!="" && /^[[:space:]]*verify_jwt[[:space:]]*=[[:space:]]*false/{print n}' \
  "$SRC/supabase/config.toml" | sort | paste -sd, - > "$STAGE/skip-jwt"
printf '%s\n' "$TAG" > "$STAGE/TAG"

# ── 5. The images, saved ───────────────────────────────────
step "Saving the images"
IMAGES=("ayonix-frs/server:$TAG" "ayonix-frs/web:$TAG")
while read -r image; do
  docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image" >/dev/null
  IMAGES+=("$image")
done < <(sed -n 's/^ *image: *\([^ ]*\).*/\1/p' "$STAGE/compose.yml" | grep -v '^ayonix-frs/' | sort -u)
mkdir -p "$PKG" "$WORK/images"
docker save "${IMAGES[@]}" | tar -xf - -C "$WORK/images"
say "${#IMAGES[@]} images, $(du -sh "$WORK/images" | cut -f1) as Docker saves them"
step "Recompressing the images' layers (zstd -$ZSTD_LEVEL: 10 to 30 minutes)"
if command -v zstd >/dev/null; then
  python3 "$HERE/repack-images.py" "$WORK/images" --level "$ZSTD_LEVEL"
else
  docker run --rm -v "$WORK/images:/img" -v "$HERE/repack-images.py:/repack-images.py:ro" ubuntu:24.04 sh -c \
    "apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends python3 zstd >/dev/null &&
     python3 /repack-images.py /img --level $ZSTD_LEVEL"
fi
tar -C "$WORK/images" -cf "$PKG/images.tar" .
rm -rf "$WORK/images"
say "images.tar: $(du -h "$PKG/images.tar" | cut -f1)"

# ── 6. The engine package ──────────────────────────────────
if [ -n "$ENGINE_FROM" ]; then
  step "The Ayonix FRS engine"
  mkdir -p "$PKG/engine"
  if [ -d "$ENGINE_FROM" ]; then
    [ -f "$ENGINE_FROM/SHA256SUMS" ] || die "--engine: $ENGINE_FROM has no SHA256SUMS (not the installed package)"
    (cd "$ENGINE_FROM" && sha256sum -c --quiet SHA256SUMS) || die "--engine: $ENGINE_FROM does not match its SHA256SUMS"
    tar -C "$(dirname "$ENGINE_FROM")" -czf "$PKG/engine/ayonix_frs_1n.tar.gz" \
      --transform "s,^$(basename "$ENGINE_FROM"),ayonix_frs_1n," "$(basename "$ENGINE_FROM")"
  else
    gzip -t "$ENGINE_FROM" || die "--engine: $ENGINE_FROM is not a .tar.gz"
    cp "$ENGINE_FROM" "$PKG/engine/ayonix_frs_1n.tar.gz"
  fi
  say "$(du -h "$PKG/engine/ayonix_frs_1n.tar.gz" | cut -f1)"
else
  say "no --engine: the customer installs the Ayonix FRS engine package themselves (see the manual)"
fi
if [ -n "$ARCFACE_PACK" ]; then
  # A container signed on another machine (the vendor's Mac): shipped as-is, so
  # the signing key never has to be on this build host. The root is injected
  # above; here we only check this is one of ours and copy it.
  [ -f "$ARCFACE_PACK" ] || die "--arcface-pack: no such file: $ARCFACE_PACK"
  head -c 7 "$ARCFACE_PACK" | grep -q "AYMLW1" || die "--arcface-pack: $ARCFACE_PACK is not an Ayonix model container"
  mkdir -p "$PKG/arcface"
  cp "$ARCFACE_PACK" "$PKG/arcface/models.AyonixMLW"
  say "ArcFace models: a pre-signed container ($(du -h "$ARCFACE_PACK" | cut -f1)) shipped as models.AyonixMLW"
elif [ -n "$ARCFACE_FROM" ]; then
  for f in det_10g.onnx w600k_r50.onnx; do [ -f "$ARCFACE_FROM/$f" ] || die "--arcface: no $f in $ARCFACE_FROM"; done
  mkdir -p "$PKG/arcface"
  if [ -n "$ENCRYPT_MODELS" ]; then
    # One encrypted, signed container; no .onnx shipped. The compiled engine
    # opens it with the embedded root (the box's YuNet detector is separate).
    members=(--member "detector=$ARCFACE_FROM/det_10g.onnx" --member "recogniser=$ARCFACE_FROM/w600k_r50.onnx")
    [ -f "$ARCFACE_FROM/2d106det.onnx" ] && members+=(--member "landmark=$ARCFACE_FROM/2d106det.onnx")
    python3 "$HERE/pack-models.py" "${members[@]}" --keys "$KEYS" --model-root "$MODEL_ROOT_HEX" \
      --model-version arcface-v1.0 --out "$PKG/arcface/models.AyonixMLW" \
      || die "packing the ArcFace models failed"
    say "ArcFace models encrypted into models.AyonixMLW (InsightFace: non-commercial research use only)"
  else
    cp "$ARCFACE_FROM/det_10g.onnx" "$ARCFACE_FROM/w600k_r50.onnx" "$PKG/arcface/"
    [ -f "$ARCFACE_FROM/2d106det.onnx" ] && cp "$ARCFACE_FROM/2d106det.onnx" "$PKG/arcface/"
    say "ArcFace models included in the clear (InsightFace: non-commercial research use only)"
  fi
fi

# ── 7. Installers and the manual ───────────────────────────
step "Installers and the user manual"
tar -C "$WORK" -czf "$PKG/server.tar.gz" server
cp "$HERE/linux/install.sh" "$PKG/install.sh"
chmod 755 "$PKG/install.sh"
mkdir -p "$PKG/windows" "$PKG/docs"
cp "$HERE/windows/Install-AyonixFRS.ps1" "$PKG/windows/"
cp "$HERE/windows/INSTALL-WINDOWS.cmd" "$PKG/INSTALL-WINDOWS.cmd"
for f in keep-running.ps1 machine-id.ps1 open-port.ps1 watch-port.ps1; do
  cp "$SRC/deploy/windows/$f" "$PKG/windows/"
done
for f in Uninstall-AyonixFRS.ps1 Show-SignIn.ps1 lock-folder.ps1; do
  cp "$HERE/windows/$f" "$PKG/windows/"
done
python3 "$HERE/manual.py" "$SRC/docs/customer/USER-MANUAL.md" "$PKG/docs/User-Manual.html" --version "$VERSION"
cp "$SRC/docs/customer/USER-MANUAL.md" "$PKG/docs/User-Manual.md"
if [ -n "$MANUAL_PDF" ]; then
  cp "$MANUAL_PDF" "$PKG/docs/User-Manual.pdf"
elif docker run --rm -v "$PKG/docs:/d" debian:bookworm-slim sh -c \
    'apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends chromium >/dev/null 2>&1 &&
     chromium --headless --no-sandbox --disable-gpu --disable-dev-shm-usage --no-pdf-header-footer --print-to-pdf-no-header \
       --print-to-pdf=/d/User-Manual.pdf file:///d/User-Manual.html >/dev/null 2>&1 && test -s /d/User-Manual.pdf'; then
  say "manual: printed to PDF"
else
  rm -f "$PKG/docs/User-Manual.pdf"
  say "warning: the manual could not be printed to PDF here: the package has its HTML and Markdown (--manual-pdf adds one)"
fi
cat > "$PKG/README.txt" <<EOF
Ayonix FRS $VERSION: face recognition server, for your own PC.

  Ubuntu 22.04 or 24.04:   sudo ./install.sh
  Windows 10 or 11:        AyonixFRS-Setup-$VERSION.exe (the setup program),
                           or right-click INSTALL-WINDOWS.cmd, Run as administrator

The user manual: docs/User-Manual.html (or .pdf). It covers installing,
signing in, the licence (send this machine's code to Ayonix), cameras, AI boxes,
backups and updates.
EOF
printf '%s\n' "$VERSION" > "$PKG/VERSION"
(cd "$PKG" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)

# ── 8. The archives ────────────────────────────────────────
step "Archives"
tar -C "$OUT" -cf - "$NAME" | { if command -v pigz >/dev/null; then pigz -1; else gzip -1; fi; } > "$OUT/$NAME-x64.tar.gz"
say "$OUT/$NAME-x64.tar.gz  $(du -h "$OUT/$NAME-x64.tar.gz" | cut -f1)"
if command -v zip >/dev/null; then
  (cd "$OUT" && zip -q -0 -r "$NAME-x64.zip" "$NAME")
  say "$OUT/$NAME-x64.zip  $(du -h "$OUT/$NAME-x64.zip" | cut -f1)"
fi
docker image rm "ayonix-frs/server:$TAG" "ayonix-frs/web:$TAG" >/dev/null 2>&1 || true

# ── 9. The Windows setup program ───────────────────────────
# NSIS holds at most 2 GiB, the program's own few hundred kB included.
pkg_bytes="$(du -sb "$PKG" | cut -f1)"
if [ -n "$EXE" ] && [ "$pkg_bytes" -gt 2100000000 ]; then
  say "warning: no setup program: the package is $pkg_bytes bytes, more than NSIS holds (2 GiB). Customers use the .zip and INSTALL-WINDOWS.cmd."
  EXE=""
fi
if [ -n "$EXE" ]; then
  step "The Windows setup program (NSIS)"
  # Windows wants four numbers for a program's version.
  vi="$(printf '%s' "$VERSION" | grep -oE '^[0-9]+(\.[0-9]+){0,3}' || true)"
  while [ -n "$vi" ] && [ "$(printf '%s' "$vi" | tr -cd . | wc -c)" -lt 3 ]; do vi="$vi.0"; done
  [ -n "$vi" ] || vi=0.0.0.0
  EXE_NAME="AyonixFRS-Setup-$VERSION.exe"
  mkdir -p "$WORK/nsis"
  cp "$HERE/windows/setup.nsi" "$WORK/nsis/"
  cp "$REPO/public/favicon.ico" "$WORK/nsis/ayonix.ico"
  docker run --rm -v "$OUT:/out" -v "$WORK/nsis:/nsis:ro" ubuntu:24.04 sh -c \
    "apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends nsis >/dev/null &&
     makensis -V2 -DVERSION='$VERSION' -DVIVERSION='$vi' -DPKG='/out/$NAME' -DOUTFILE='/out/$EXE_NAME' -DICON=/nsis/ayonix.ico /nsis/setup.nsi" \
    || die "the setup program could not be built"
  say "$OUT/$EXE_NAME  $(du -h "$OUT/$EXE_NAME" | cut -f1) (not signed: Windows SmartScreen asks before it runs)"
fi
say ""
say "Package: $PKG"
