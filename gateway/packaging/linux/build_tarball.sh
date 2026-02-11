#!/bin/bash
# Build Linux tar.gz for Ayonix Camera Gateway
set -euo pipefail

VERSION="${1:-1.0.0}"
GATEWAY_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DIST_DIR="$GATEWAY_DIR/dist/linux"
PKG_NAME="ayonix-camera-gateway-${VERSION}"

echo "=== Building Ayonix Camera Gateway v${VERSION} for Linux ==="

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR/$PKG_NAME/bin"

cd "$GATEWAY_DIR"

# Build with PyInstaller
pyinstaller packaging/pyinstaller/service.spec --distpath "$DIST_DIR/$PKG_NAME/bin" --workpath "$DIST_DIR/build" -y
pyinstaller packaging/pyinstaller/tray.spec --distpath "$DIST_DIR/$PKG_NAME/bin" --workpath "$DIST_DIR/build" -y

# Copy systemd unit
cp packaging/linux/ayonix-gateway.service "$DIST_DIR/$PKG_NAME/"

# Copy install script
cat > "$DIST_DIR/$PKG_NAME/install.sh" <<'INSTALL'
#!/bin/bash
set -euo pipefail
INSTALL_DIR="/opt/ayonix-gateway"
echo "Installing Ayonix Camera Gateway to $INSTALL_DIR..."
sudo mkdir -p "$INSTALL_DIR"
sudo cp bin/AyonixGatewayService "$INSTALL_DIR/"
sudo cp bin/AyonixGatewayTray "$INSTALL_DIR/" 2>/dev/null || true
sudo cp ayonix-gateway.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable ayonix-gateway
sudo systemctl start ayonix-gateway
echo "Installed and started. Check: sudo systemctl status ayonix-gateway"
INSTALL
chmod +x "$DIST_DIR/$PKG_NAME/install.sh"

# Create tarball
cd "$DIST_DIR"
tar -czf "${PKG_NAME}.tar.gz" "$PKG_NAME"
SHA=$(sha256sum "${PKG_NAME}.tar.gz" | awk '{print $1}')
echo "$SHA" > "${PKG_NAME}.tar.gz.sha256"

echo "→ Tarball: $DIST_DIR/${PKG_NAME}.tar.gz"
echo "→ SHA256: $SHA"
echo "=== Linux build complete ==="
