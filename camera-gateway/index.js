/**
 * Ayonix Camera Gateway - Reference Implementation
 *
 * Polls the Ayonix SaaS for commands and executes them locally.
 * Handles: ONVIF discovery, RTSP testing, snapshot capture.
 */

const { execSync, spawn } = require("child_process");

const GATEWAY_ID = process.env.GATEWAY_ID;
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN;
const CLOUD_API_BASE = process.env.CLOUD_API_BASE;
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL_MS || "2000");

if (!GATEWAY_ID || !GATEWAY_TOKEN || !CLOUD_API_BASE) {
  console.error("Missing required env vars: GATEWAY_ID, GATEWAY_TOKEN, CLOUD_API_BASE");
  console.error("Run 'node pair.js --code <CODE>' first to obtain credentials.");
  process.exit(1);
}

const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${GATEWAY_TOKEN}`,
};

async function api(path, opts = {}) {
  const url = `${CLOUD_API_BASE}${path}`;
  const res = await fetch(url, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  return res.json();
}

// ---- Heartbeat ----
async function heartbeat() {
  try {
    await api(`/gateways/${GATEWAY_ID}/heartbeat`, {
      method: "POST",
      body: JSON.stringify({ version: "1.0.0" }),
    });
  } catch (e) {
    console.error("Heartbeat failed:", e.message);
  }
}

// ---- Command Handlers ----
async function handleOnvifDiscover(params) {
  // In production, use the 'onvif' npm package for WS-Discovery
  // This is a scaffold that demonstrates the interface
  const Onvif = require("onvif");
  return new Promise((resolve) => {
    const found = [];
    const timeout = (params.timeoutSec || 10) * 1000;

    Onvif.Discovery.probe({ timeout }, (err, cams) => {
      if (err) {
        resolve({ found: [], error: err.message });
        return;
      }
      for (const cam of cams || []) {
        found.push({
          ip: cam.hostname || "",
          port: cam.port || 80,
          xaddr: cam.xaddrs?.[0] || "",
          manufacturer: cam.manufacturer || "Unknown",
          model: cam.model || "Unknown",
          authRequired: true,
        });
      }
      resolve({ found });
    });
  });
}

async function handleOnvifProfiles(params) {
  const Onvif = require("onvif");
  return new Promise((resolve, reject) => {
    const cam = new Onvif.Cam(
      { hostname: new URL(params.xaddr).hostname, port: new URL(params.xaddr).port || 80, username: params.username, password: params.password },
      (err) => {
        if (err) return reject(err);
        cam.getProfiles((err2, profiles) => {
          if (err2) return reject(err2);
          resolve({
            profiles: profiles.map((p) => ({ name: p.name, token: p.$.token })),
          });
        });
      }
    );
  });
}

async function handleOnvifStreamUri(params) {
  const Onvif = require("onvif");
  return new Promise((resolve, reject) => {
    const cam = new Onvif.Cam(
      { hostname: new URL(params.xaddr).hostname, port: new URL(params.xaddr).port || 80, username: params.username, password: params.password },
      (err) => {
        if (err) return reject(err);
        cam.getStreamUri({ profileToken: params.profileToken }, (err2, stream) => {
          if (err2) return reject(err2);
          resolve({ rtspUrl: stream.uri });
        });
      }
    );
  });
}

async function handleRtspTest(params) {
  return new Promise((resolve) => {
    try {
      const timeout = (params.timeoutSec || 8) * 1000;
      const proc = spawn("ffprobe", [
        "-v", "quiet", "-print_format", "json", "-show_streams",
        "-rtsp_transport", "tcp", "-timeout", String(timeout * 1000),
        params.rtspUrl,
      ]);
      let output = "";
      proc.stdout.on("data", (d) => (output += d.toString()));
      const timer = setTimeout(() => { proc.kill(); resolve({ ok: false, details: { error: "Timeout" } }); }, timeout + 2000);
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          try {
            const info = JSON.parse(output);
            const video = info.streams?.find((s) => s.codec_type === "video");
            resolve({
              ok: true,
              details: {
                codec: video?.codec_name || "unknown",
                resolution: `${video?.width || "?"}x${video?.height || "?"}`,
                fps: video?.r_frame_rate || "?",
              },
            });
          } catch {
            resolve({ ok: true, details: {} });
          }
        } else {
          resolve({ ok: false, details: { error: "Connection failed" } });
        }
      });
    } catch (e) {
      resolve({ ok: false, details: { error: e.message } });
    }
  });
}

async function handleSnapshot(params) {
  return new Promise((resolve) => {
    try {
      const width = params.width || 1280;
      const proc = spawn("ffmpeg", [
        "-rtsp_transport", "tcp",
        "-i", params.rtspUrl,
        "-vframes", "1",
        "-vf", `scale=${width}:-1`,
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-",
      ]);
      const chunks = [];
      proc.stdout.on("data", (d) => chunks.push(d));
      const timer = setTimeout(() => { proc.kill(); resolve({ error: "Snapshot timeout" }); }, 15000);
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 && chunks.length > 0) {
          const buf = Buffer.concat(chunks);
          resolve({ imageBase64: `data:image/jpeg;base64,${buf.toString("base64")}` });
        } else {
          resolve({ error: "Failed to capture snapshot" });
        }
      });
    } catch (e) {
      resolve({ error: e.message });
    }
  });
}

const HANDLERS = {
  ONVIF_DISCOVER: handleOnvifDiscover,
  ONVIF_PROFILES: handleOnvifProfiles,
  ONVIF_STREAM_URI: handleOnvifStreamUri,
  RTSP_TEST: handleRtspTest,
  SNAPSHOT: handleSnapshot,
};

// ---- Poll Loop ----
async function pollCommands() {
  try {
    const data = await api(`/gateways/${GATEWAY_ID}/commands/pull`);
    for (const cmd of data.commands || []) {
      console.log(`Executing command: ${cmd.command_type} (${cmd.id})`);
      const handler = HANDLERS[cmd.command_type];
      let result = null;
      let error = null;
      if (!handler) {
        error = `Unknown command type: ${cmd.command_type}`;
      } else {
        try {
          result = await handler(cmd.params || {});
          if (result?.error) {
            error = result.error;
            result = null;
          }
        } catch (e) {
          error = e.message;
        }
      }
      await api(`/gateways/${GATEWAY_ID}/commands/${cmd.id}/result`, {
        method: "POST",
        body: JSON.stringify({ result, error }),
      });
      console.log(`Command ${cmd.id} completed: ${error ? "ERROR" : "OK"}`);
    }
  } catch (e) {
    console.error("Poll error:", e.message);
  }
}

// ---- Main ----
console.log(`Ayonix Camera Gateway v1.0.0`);
console.log(`Gateway ID: ${GATEWAY_ID}`);
console.log(`Cloud API: ${CLOUD_API_BASE}`);
console.log(`Poll interval: ${POLL_INTERVAL}ms`);
console.log("Starting...");

heartbeat();
setInterval(heartbeat, 30000);
setInterval(pollCommands, POLL_INTERVAL);
pollCommands();
