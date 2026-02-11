/**
 * Pairing script for Ayonix Camera Gateway
 * Usage: node pair.js --code ABCD1234 --api https://xxx.supabase.co/functions/v1/gateway-api
 */

const args = process.argv.slice(2);
const codeIdx = args.indexOf("--code");
const apiIdx = args.indexOf("--api");

if (codeIdx === -1 || !args[codeIdx + 1]) {
  console.error("Usage: node pair.js --code <PAIRING_CODE> --api <CLOUD_API_BASE>");
  process.exit(1);
}

const code = args[codeIdx + 1];
const apiBase = apiIdx !== -1 ? args[apiIdx + 1] : process.env.CLOUD_API_BASE;

if (!apiBase) {
  console.error("Provide --api <URL> or set CLOUD_API_BASE env var");
  process.exit(1);
}

const os = require("os");

async function pair() {
  console.log(`Pairing with code: ${code}`);
  console.log(`API: ${apiBase}`);

  const res = await fetch(`${apiBase}/gateways/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      name: os.hostname(),
      os: `${os.platform()} ${os.arch()}`,
      version: "1.0.0",
    }),
  });

  const data = await res.json();

  if (!res.ok) {
    console.error("Pairing failed:", data.error);
    process.exit(1);
  }

  console.log("\n✅ Pairing successful!\n");
  console.log("Add these to your environment:\n");
  console.log(`  export GATEWAY_ID="${data.gateway_id}"`);
  console.log(`  export GATEWAY_TOKEN="${data.gateway_token}"`);
  console.log(`  export CLOUD_API_BASE="${data.cloud_api_base}"`);
  console.log("\nThen run: npm start");
}

pair().catch((e) => {
  console.error("Error:", e.message);
  process.exit(1);
});
