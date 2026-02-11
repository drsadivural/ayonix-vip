#!/usr/bin/env bash
# publish_manifest.sh — Manually publish a gateway release manifest to SaaS
#
# Usage:
#   SAAS_BASE_URL=https://your-project.supabase.co \
#   GATEWAY_RELEASE_PUBLISH_TOKEN=your-token \
#   bash scripts/publish_manifest.sh <version> <github-org/repo>
#
# Example:
#   bash scripts/publish_manifest.sh 1.0.1 AyonixCorp/camera-gateway

set -euo pipefail

VERSION="${1:?Usage: publish_manifest.sh <version> <github-org/repo>}"
REPO="${2:?Usage: publish_manifest.sh <version> <github-org/repo>}"
SAAS_BASE_URL="${SAAS_BASE_URL:?Set SAAS_BASE_URL env var}"
GATEWAY_RELEASE_PUBLISH_TOKEN="${GATEWAY_RELEASE_PUBLISH_TOKEN:?Set GATEWAY_RELEASE_PUBLISH_TOKEN env var}"

TAG="gateway-v${VERSION}"
RELEASE_URL="https://github.com/${REPO}/releases/tag/${TAG}"
DL_BASE="https://github.com/${REPO}/releases/download/${TAG}"

WIN_FILE="AyonixCameraGateway-Setup-${VERSION}.exe"
MAC_FILE="AyonixCameraGateway-${VERSION}.dmg"
LIN_FILE="ayonix-camera-gateway-${VERSION}.tar.gz"

# Compute SHA256 if local artifacts exist
compute_sha() {
  local f="$1"
  if [ -f "$f" ]; then
    sha256sum "$f" | awk '{print $1}'
  else
    echo ""
  fi
}

WIN_SHA=$(compute_sha "dist/windows/${WIN_FILE}")
MAC_SHA=$(compute_sha "dist/macos/${MAC_FILE}")
LIN_SHA=$(compute_sha "dist/linux/${LIN_FILE}")

echo "Publishing release manifest v${VERSION}..."

curl -fSs -X POST "${SAAS_BASE_URL}/functions/v1/gateway-api/gateway-releases" \
  -H "Authorization: Bearer ${GATEWAY_RELEASE_PUBLISH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d @- <<EOF
{
  "version": "${VERSION}",
  "releaseNotesUrl": "${RELEASE_URL}",
  "windowsUrl": "${DL_BASE}/${WIN_FILE}",
  "windowsSha256": "${WIN_SHA}",
  "windowsFilename": "${WIN_FILE}",
  "macosUrl": "${DL_BASE}/${MAC_FILE}",
  "macosSha256": "${MAC_SHA}",
  "macosFilename": "${MAC_FILE}",
  "linuxUrl": "${DL_BASE}/${LIN_FILE}",
  "linuxSha256": "${LIN_SHA}",
  "linuxFilename": "${LIN_FILE}"
}
EOF

echo ""
echo "✅ Release v${VERSION} published successfully"
