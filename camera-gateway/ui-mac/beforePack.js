const fs = require('fs');
const path = require('path');

// Called by electron-builder before each arch-specific pack.
// Copies only the architecture-matching gateway binary into extraResources source.
exports.default = async function (context) {
  const arch = context.arch;           // 1 = x64, 3 = arm64
  const archName = arch === 1 ? 'x64' : 'arm64';
  const distDir = path.resolve(__dirname, '..', 'dist');
  const stagingDir = path.resolve(distDir, 'gateway-staging');

  // Clean and recreate staging dir
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  const src = path.join(distDir, `gateway-macos-${archName}`);
  const dest = path.join(stagingDir, `gateway-macos-${archName}`);

  if (!fs.existsSync(src)) {
    throw new Error(`Gateway binary not found: ${src}`);
  }

  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);

  console.log(`[beforePack] Staged gateway-macos-${archName} for ${archName} build`);
};
