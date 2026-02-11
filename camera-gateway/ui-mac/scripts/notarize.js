/* eslint-disable no-console */
const { notarize } = require("@electron/notarize");
const path = require("path");

exports.default = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context;
  if (electronPlatformName !== "darwin") return;

  const appName = context.packager.appInfo.productFilename;

  const appleId = process.env.APPLE_ID;
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  if (!appleId || !appleIdPassword || !teamId) {
    console.warn("⚠️  Notarization skipped: missing APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID");
    return;
  }

  const appPath = path.join(appOutDir, `${appName}.app`);
  console.log(`Notarizing: ${appPath}`);
  console.log(`  Apple ID: ${appleId}`);
  console.log(`  Team ID:  ${teamId}`);

  try {
    await notarize({
      appPath,
      appleId,
      appleIdPassword,
      teamId,
    });
    console.log("✅ Notarization complete.");
  } catch (err) {
    console.error("❌ Notarization failed:", err.message);
    // Log full error for CI debugging
    console.error(err);
    throw err;
  }
};
