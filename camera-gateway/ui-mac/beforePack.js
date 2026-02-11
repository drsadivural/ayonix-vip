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

  // Copy BOTH binaries so the file list is identical across x64 and arm64 builds.
  // This prevents the universal merge "mismatch" error.
  for (const arch of ['x64', 'arm64']) {
    const src = path.join(distDir, `gateway-macos-${arch}`);
    const dest = path.join(stagingDir, `gateway-macos-${arch}`);

    if (!fs.existsSync(src)) {
      throw new Error(`Gateway binary not found: ${src}`);
    }

    fs.copyFileSync(src, dest);
    fs.chmodSync(dest, 0o755);
  }

  console.log(`[beforePack] Staged both gateway binaries for ${archName} build`);
};
