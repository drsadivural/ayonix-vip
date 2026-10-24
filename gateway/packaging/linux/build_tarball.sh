#!/usr/bin/env bash
# Build the Linux edge package: a self-contained gateway binary plus its
# installer, as dist/linux/ayonix-camera-gateway-<version>-linux-x86_64.tar.gz.
#
#   packaging/linux/build_tarball.sh <version>
#
# Needs Python with requirements.txt and pyinstaller installed, and Node/npm
# for the local web console (skipped with a warning if npm is missing).
# Build on the oldest distribution you support: the binary needs a glibc at
# least as new as the build machine's.
set -euo pipefail

VERSION="${1:?usage: build_tarball.sh <version>}"
GATEWAY_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DIST_DIR="$GATEWAY_DIR/dist/linux"
PKG_NAME="ayonix-camera-gateway-${VERSION}-linux-x86_64"
STAGE="$DIST_DIR/$PKG_NAME"
PYTHON="${PYTHON:-python3}"

echo "=== Ayonix Camera Gateway ${VERSION} — Linux package ==="
rm -rf "$DIST_DIR" "$GATEWAY_DIR/build/linux"
mkdir -p "$STAGE/bin"
cd "$GATEWAY_DIR"

# Stamp the build identity the binary reports (--version, /health, logs), the
# way scripts/write-windows-build-identity.ps1 does for Windows. The committed
# build_info.py is put back afterwards so a local build leaves no changes.
mkdir -p "$GATEWAY_DIR/build"
cp build_info.py "$GATEWAY_DIR/build/build_info.py.orig"
trap 'cp "$GATEWAY_DIR/build/build_info.py.orig" "$GATEWAY_DIR/build_info.py"' EXIT
COMMIT="${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || echo dev)}"
cat > build_info.py <<IDENTITY
"""Auto-generated Linux build identity. Do not edit packaged artifacts."""
APP_VERSION = "$VERSION"
GIT_COMMIT = "$COMMIT"
BUILD_TIMESTAMP = "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
BUILD_MODE = "release"
INSTALLER_VERSION = "$VERSION"
BUILD_SCHEMA = "ayonix-build-identity-v1"
from _build_info_runtime import *  # noqa: F401,F403
IDENTITY

# The local web console is bundled into the binary when ui/dist exists.
if command -v npm >/dev/null; then
  (cd ui && npm install --no-audit --no-fund --no-package-lock && npm run build)
else
  echo "WARNING: npm not found — building without the local web console" >&2
fi

"$PYTHON" -m PyInstaller --clean --noconfirm packaging/pyinstaller/service.spec \
  --distpath "$STAGE/bin" --workpath "$GATEWAY_DIR/build/linux"

# The binary must start, carry this version, and answer the command line the
# installer uses.
"$STAGE/bin/AyonixGatewayService" --version | grep -q "app_version=$VERSION " \
  || { echo "binary does not report version $VERSION" >&2; exit 1; }
"$STAGE/bin/AyonixGatewayService" --self-test-imports
"$STAGE/bin/AyonixGatewayService" status --config-dir "$GATEWAY_DIR/build/linux/selftest" --json >/dev/null

install -m 0755 installer/install.sh "$STAGE/install.sh"
install -m 0755 installer/uninstall.sh "$STAGE/uninstall.sh"
install -m 0644 packaging/linux/INSTALL.txt "$STAGE/INSTALL.txt"
echo "$VERSION" > "$STAGE/VERSION"

cd "$DIST_DIR"
tar --owner=0 --group=0 -czf "${PKG_NAME}.tar.gz" "$PKG_NAME"
sha256sum "${PKG_NAME}.tar.gz" | awk '{print $1}' > "${PKG_NAME}.tar.gz.sha256"

echo "→ $DIST_DIR/${PKG_NAME}.tar.gz"
echo "→ SHA256 $(cat "${PKG_NAME}.tar.gz.sha256")"
