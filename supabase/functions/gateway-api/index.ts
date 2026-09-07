import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { bearerToken, timingSafeEqual } from "../_shared/timing-safe-equal.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function err(message: string, status = 400) {
  return json({ error: message }, status);
}

function normalizeCameraStatus(status: unknown, hasRtspUrl: boolean): "ONLINE" | "OFFLINE" | "ERROR" | "UNKNOWN" {
  if (hasRtspUrl) return "ONLINE";
  if (status === "ONLINE" || status === "OFFLINE" || status === "ERROR" || status === "UNKNOWN") {
    return status;
  }
  return "UNKNOWN";
}

// Simple hash for gateway tokens (production should use bcrypt)
async function hashToken(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(token);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function generateToken(): string {
  const arr = new Uint8Array(32);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/gateway-api/, "");
  const method = req.method;

  const sb = createClient(supabaseUrl, serviceKey);

  // --- Determine if this is a gateway-machine route (uses Bearer gateway token) ---
  const gatewayMachineRoutes = [
    /^\/gateways\/[^/]+\/heartbeat$/,
    /^\/gateways\/[^/]+\/commands\/pull$/,
    /^\/gateways\/[^/]+\/commands\/[^/]+\/result$/,
    /^\/gateways\/[^/]+\/cameras\/upsert$/,
  ];
  const isGatewayMachineRoute = gatewayMachineRoutes.some((r) => r.test(path));
  // Pairing is called by the gateway app before it has a user JWT
  const isGatewayPairRoute = path === "/gateways/pair" && method === "POST";
  // Release manifest is public
  const isPublicRoute = path === "/gateway-releases/latest" && method === "GET";
  // Release publish uses its own token auth
  const isReleasePublish = path === "/gateway-releases" && method === "POST";

  // --- Authenticate UI routes via user JWT ---
  let uiUserTenantId: string | null = null;
  let uiUserIsPlatformAdmin = false;

  if (!isGatewayMachineRoute && !isGatewayPairRoute && !isPublicRoute && !isReleasePublish) {
    const authHeader = req.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return err("Unauthorized", 401);
    }
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) {
      return err("Unauthorized — invalid token", 401);
    }
    // Resolve caller's tenant
    const { data: profile } = await sb
      .from("profiles")
      .select("tenant_id, is_platform_admin")
      .eq("id", user.id)
      .single();
    uiUserTenantId = profile?.tenant_id ?? null;
    uiUserIsPlatformAdmin = profile?.is_platform_admin ?? false;
  }

  // Helper: enforce tenant ownership for UI routes
  function enforceUiTenant(requestedTenantId: string | null): Response | null {
    if (!requestedTenantId) return err("tenant_id required");
    if (uiUserIsPlatformAdmin) return null;
    if (requestedTenantId !== uiUserTenantId) {
      return err("Forbidden: tenant mismatch", 403);
    }
    return null;
  }

  try {
    // ========================
    // PAIRING CODES (UI calls)
    // ========================
    if (path === "/pairing-codes" && method === "POST") {
      const { tenant_id } = await req.json();
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;

      const code = generateCode();
      const expires_at = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      const { data, error } = await sb
        .from("pairing_codes")
        .insert({ tenant_id, code, expires_at })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    if (path === "/pairing-codes" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const { data, error } = await sb
        .from("pairing_codes")
        .select("*")
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // GATEWAY PAIRING (called by gateway app)
    // ========================
    if (path === "/gateways/pair" && method === "POST") {
      const { code, name, os, version } = await req.json();
      if (!code) return err("code required");

      // Find valid pairing code
      const { data: pc, error: pcErr } = await sb
        .from("pairing_codes")
        .select("*")
        .eq("code", code.toUpperCase())
        .is("claimed_at", null)
        .gt("expires_at", new Date().toISOString())
        .single();

      if (pcErr || !pc) return err("Invalid or expired pairing code", 401);

      // Create gateway
      const { data: gw, error: gwErr } = await sb
        .from("gateways")
        .insert({
          tenant_id: pc.tenant_id,
          name: name || "Gateway",
          os: os || "unknown",
          version: version || "0.0.0",
          status: "ONLINE",
          last_seen_at: new Date().toISOString(),
        })
        .select()
        .single();
      if (gwErr) return err(gwErr.message, 500);

      // Generate token
      const token = generateToken();
      const token_hash = await hashToken(token);

      const { error: tkErr } = await sb
        .from("gateway_tokens")
        .insert({ gateway_id: gw.id, token_hash });
      if (tkErr) return err(tkErr.message, 500);

      // Mark pairing code as claimed
      await sb
        .from("pairing_codes")
        .update({ claimed_at: new Date().toISOString() })
        .eq("id", pc.id);

      // Resolve tenant display name
      const { data: tenantRow } = await sb
        .from("tenants")
        .select("company_name")
        .eq("id", pc.tenant_id)
        .maybeSingle();

      return json({
        gateway_id: gw.id,
        gateway_token: token,
        tenant_id: pc.tenant_id,
        tenant_name: tenantRow?.company_name || "Tenant",
        cloud_api_base: supabaseUrl + "/functions/v1/gateway-api",
      });
    }

    // ========================
    // GATEWAY AUTH HELPER
    // ========================
    async function authenticateGateway(): Promise<{ gateway_id: string; tenant_id: string } | null> {
      const auth = req.headers.get("authorization");
      if (!auth?.startsWith("Bearer ")) return null;
      const token = auth.slice(7);
      const hashed = await hashToken(token);

      const { data: tk } = await sb
        .from("gateway_tokens")
        .select("gateway_id, revoked_at")
        .eq("token_hash", hashed)
        .single();

      if (!tk || tk.revoked_at) return null;

      const { data: gw } = await sb
        .from("gateways")
        .select("id, tenant_id")
        .eq("id", tk.gateway_id)
        .single();

      return gw ? { gateway_id: gw.id, tenant_id: gw.tenant_id } : null;
    }

    // ========================
    // GATEWAY HEARTBEAT
    // ========================
    const heartbeatMatch = path.match(/^\/gateways\/([^/]+)\/heartbeat$/);
    if (heartbeatMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const body = await req.json().catch(() => ({}));
      await sb
        .from("gateways")
        .update({
          status: "ONLINE",
          last_seen_at: new Date().toISOString(),
          version: body.version || undefined,
        })
        .eq("id", gwAuth.gateway_id);

      return json({ ok: true });
    }

    // ========================
    // GATEWAY COMMAND PULL (gateway polls this)
    // ========================
    const pullMatch = path.match(/^\/gateways\/([^/]+)\/commands\/pull$/);
    if (pullMatch && method === "GET") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const { data } = await sb
        .from("gateway_commands")
        .select("*")
        .eq("gateway_id", gwAuth.gateway_id)
        .eq("status", "PENDING")
        .order("created_at", { ascending: true })
        .limit(10);

      // Mark as IN_PROGRESS
      if (data && data.length > 0) {
        const ids = data.map((c: any) => c.id);
        await sb
          .from("gateway_commands")
          .update({ status: "IN_PROGRESS" })
          .in("id", ids);
      }

      return json({ commands: data || [] });
    }

    // ========================
    // GATEWAY COMMAND RESULT (gateway posts result)
    // ========================
    const resultMatch = path.match(/^\/gateways\/([^/]+)\/commands\/([^/]+)\/result$/);
    if (resultMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const commandId = resultMatch[2];
      const body = await req.json();

      await sb
        .from("gateway_commands")
        .update({
          status: body.error ? "ERROR" : "DONE",
          result: body.result || null,
          error: body.error || null,
        })
        .eq("id", commandId)
        .eq("gateway_id", gwAuth.gateway_id);

      return json({ ok: true });
    }

    // ========================
    // COMMANDS (UI creates commands, polls status)
    // ========================
    if (path === "/commands" && method === "POST") {
      const { tenant_id, gateway_id, command_type, params } = await req.json();
      if (!tenant_id || !gateway_id || !command_type)
        return err("tenant_id, gateway_id, command_type required");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;

      const { data, error } = await sb
        .from("gateway_commands")
        .insert({ tenant_id, gateway_id, command_type, params: params || {} })
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    const cmdPollMatch = path.match(/^\/commands\/([^/]+)$/);
    if (cmdPollMatch && method === "GET") {
      const commandId = cmdPollMatch[1];
      const { data, error } = await sb
        .from("gateway_commands")
        .select("*")
        .eq("id", commandId)
        .single();
      if (error) return err(error.message, 404);
      // Enforce tenant ownership on the returned command
      const tErr = enforceUiTenant(data?.tenant_id);
      if (tErr) return tErr;
      return json(data);
    }

    // ========================
    // GATEWAYS CRUD (UI)
    // ========================
    if (path === "/gateways" && method === "GET") {
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;
      const { data, error } = await sb
        .from("gateways")
        .select("*")
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false });
      if (error) return err(error.message, 500);
      return json(data);
    }

    if (path.match(/^\/gateways\/([^/]+)$/) && method === "PATCH") {
      const gwId = path.split("/")[2];
      const body = await req.json();
      // Verify gateway belongs to caller's tenant
      const { data: gw } = await sb.from("gateways").select("tenant_id").eq("id", gwId).single();
      const tErr = enforceUiTenant(gw?.tenant_id ?? null);
      if (tErr) return tErr;
      const { data, error } = await sb
        .from("gateways")
        .update({ name: body.name })
        .eq("id", gwId)
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    if (path.match(/^\/gateways\/([^/]+)\/revoke$/) && method === "POST") {
      const gwId = path.split("/")[2];
      // Verify gateway belongs to caller's tenant
      const { data: gwCheck } = await sb.from("gateways").select("tenant_id").eq("id", gwId).single();
      const tErr = enforceUiTenant(gwCheck?.tenant_id ?? null);
      if (tErr) return tErr;
      const { error: tkErr } = await sb
        .from("gateway_tokens")
        .update({ revoked_at: new Date().toISOString() })
        .eq("gateway_id", gwId);
      if (tkErr) return err(tkErr.message, 500);

      // Set gateway offline
      await sb
        .from("gateways")
        .update({ status: "REVOKED" })
        .eq("id", gwId);

      return json({ ok: true });
    }

    // ========================
    // RELEASE MANIFEST (public, used by download UI)
    // ========================
    if (path === "/gateway-releases/latest" && method === "GET") {
      const { data: release } = await sb
        .from("gateway_releases")
        .select("*")
        .eq("is_latest", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      if (!release) {
        return json({
          version: null,
          releaseNotesUrl: null,
          artifacts: { windows: {}, macos: {}, linux: {} },
        });
      }

      return json({
        version: release.version,
        releaseNotesUrl: release.release_notes_url,
        artifacts: {
          windows: {
            url: release.windows_url || "",
            sha256: release.windows_sha256 || "",
            filename: release.windows_filename || `AyonixCameraGateway-Setup-${release.version}.exe`,
          },
          macos: {
            url: release.macos_url || "",
            sha256: release.macos_sha256 || "",
            filename: release.macos_filename || `AyonixCameraGateway-${release.version}.dmg`,
          },
          linux: {
            url: release.linux_url || "",
            sha256: release.linux_sha256 || "",
            filename: release.linux_filename || `ayonix-camera-gateway-${release.version}.tar.gz`,
          },
        },
      });
    }

    // ========================
    // ADMIN: UPSERT RELEASE (POST /gateway-releases)
    // Requires: Authorization: Bearer <GATEWAY_RELEASE_PUBLISH_TOKEN>
    // ========================
    if (path === "/gateway-releases" && method === "POST") {
      const publishToken = Deno.env.get("GATEWAY_RELEASE_PUBLISH_TOKEN");
      if (!publishToken) return err("Server misconfigured: publish token not set", 500);

      const presented = bearerToken(req.headers.get("authorization"));
      if (!presented || !(await timingSafeEqual(presented, publishToken))) {
        return err("Unauthorized", 401);
      }

      const body = await req.json();
      if (!body.version) return err("version required");

      // Mark all existing as not latest
      await sb.from("gateway_releases").update({ is_latest: false }).eq("is_latest", true);

      const { data, error } = await sb
        .from("gateway_releases")
        .upsert(
          {
            version: body.version,
            release_notes_url: body.release_notes_url || body.releaseNotesUrl || null,
            windows_url: body.windows_url || body.windowsUrl || null,
            windows_sha256: body.windows_sha256 || body.windowsSha256 || null,
            windows_filename: body.windows_filename || body.windowsFilename || `AyonixCameraGateway-Setup-${body.version}.exe`,
            macos_url: body.macos_url || body.macosUrl || null,
            macos_sha256: body.macos_sha256 || body.macosSha256 || null,
            macos_filename: body.macos_filename || body.macosFilename || `AyonixCameraGateway-${body.version}.dmg`,
            linux_url: body.linux_url || body.linuxUrl || null,
            linux_sha256: body.linux_sha256 || body.linuxSha256 || null,
            linux_filename: body.linux_filename || body.linuxFilename || `ayonix-camera-gateway-${body.version}.tar.gz`,
            is_latest: true,
          },
          { onConflict: "version" }
        )
        .select()
        .single();
      if (error) return err(error.message, 500);
      return json(data);
    }

    // ========================
    // CAMERA UPSERT (called by gateway to sync cameras)
    // ========================
    const cameraUpsertMatch = path.match(/^\/gateways\/([^/]+)\/cameras\/upsert$/);
    if (cameraUpsertMatch && method === "POST") {
      const gwAuth = await authenticateGateway();
      if (!gwAuth) return err("Unauthorized", 401);

      const body = await req.json();
      const cameras = body.cameras || [];
      if (!Array.isArray(cameras)) return err("cameras must be an array");

      // Two-pass to resolve NVR -> child parent links by gateway-local IDs
      const localToCloud: Record<string, string> = {};
      const ordered = [
        ...cameras.filter((c: any) => (c.kind || "CAMERA") === "NVR"),
        ...cameras.filter((c: any) => (c.kind || "CAMERA") !== "NVR"),
      ];
      const results: any[] = [];
      for (const cam of ordered) {
        if (!cam.name) continue;
        const maskedUrl = cam.rtsp_url
          ? cam.rtsp_url.replace(/:\/\/([^:]+):([^@]+)@/, "://***:***@")
          : null;
        const maskedSub = cam.substream_url
          ? cam.substream_url.replace(/:\/\/([^:]+):([^@]+)@/, "://***:***@")
          : null;
        const parentCloudId = cam.parent_local_id ? localToCloud[cam.parent_local_id] || null : null;

        // Look up the existing registered camera by stable identifiers FIRST
        // (mac → serial → xaddr) and only fall back to name as a last resort.
        // Matching by name alone is unsafe: two physical cameras of the same
        // model often advertise identical default names, which previously
        // caused one device's IP/telemetry to overwrite the other's record
        // (e.g. surfacing as a false "Possible IP Change Detected").
        let existingCamera: any = null;
        let matchedBy: "mac" | "serial" | "xaddr" | "name" | null = null;
        const tryFind = async (col: string, val: any) => {
          if (!val) return null;
          const { data } = await sb
            .from("cameras")
            .select("id, ip, rtsp_url, substream_url, xaddr, mac, serial, onvif_username, onvif_password, port, type, kind, name")
            .eq("gateway_id", gwAuth.gateway_id)
            .eq(col, val)
            .maybeSingle();
          return data || null;
        };
        existingCamera = await tryFind("mac", cam.mac);
        if (existingCamera) matchedBy = "mac";
        if (!existingCamera) {
          existingCamera = await tryFind("serial", cam.serial);
          if (existingCamera) matchedBy = "serial";
        }
        if (!existingCamera) {
          existingCamera = await tryFind("xaddr", cam.xaddr);
          if (existingCamera) matchedBy = "xaddr";
        }
        if (!existingCamera) {
          // Fall back to name ONLY when it is unambiguous within this gateway.
          const { data: nameMatches } = await sb
            .from("cameras")
            .select("id, ip, rtsp_url, substream_url, xaddr, mac, serial, onvif_username, onvif_password, port, type, kind, name")
            .eq("gateway_id", gwAuth.gateway_id)
            .eq("name", cam.name);
          if (nameMatches && nameMatches.length === 1) {
            existingCamera = nameMatches[0];
            matchedBy = "name";
          } else if (nameMatches && nameMatches.length > 1) {
            console.warn(
              `[registry-protection] Skipping name-based match for "${cam.name}" — ${nameMatches.length} ambiguous rows on gateway ${gwAuth.gateway_id}. ` +
              `Provide mac/serial/xaddr to disambiguate.`
            );
            continue;
          }
        }

        if (existingCamera) {
          // ===== REGISTRY PROTECTION =====
          // A registered camera's identity and connection settings are
          // IMMUTABLE from the gateway sync path. We only update mutable
          // runtime telemetry (status, resolution/fps, last_seen_at) and
          // record `discovered_ip` if the network address has drifted, so
          // the UI can prompt the user to confirm the change.
          const incomingIp = cam.ip || null;
          const ipChanged = !!incomingIp && !!existingCamera.ip && incomingIp !== existingCamera.ip;

          if (ipChanged && matchedBy !== "mac" && matchedBy !== "serial") {
            console.warn(
              `[registry-protection] Ignoring weak-match IP drift for camera ${existingCamera.id}: ` +
              `registered=${existingCamera.ip} discovered=${incomingIp} matched_by=${matchedBy}. MAC or serial required.`
            );
            continue;
          }

          const cameraStatus = normalizeCameraStatus(cam.status, !!existingCamera.rtsp_url);
          const updatePayload: Record<string, unknown> = {
            status: cameraStatus,
            resolution: cam.resolution || null,
            fps: cam.fps || null,
            vendor: cam.vendor || null,
            model: cam.model || null,
            last_seen_at: cameraStatus === "ONLINE" ? new Date().toISOString() : null,
          };
          if (ipChanged) {
            updatePayload.discovered_ip = incomingIp;
            updatePayload.discovered_ip_at = new Date().toISOString();
            console.warn(
              `[registry-protection] IP drift on camera ${existingCamera.id}: ` +
              `registered=${existingCamera.ip} discovered=${incomingIp} (NOT applied — awaiting user approval)`
            );
          }

          const { data, error } = await sb
            .from("cameras")
            .update(updatePayload)
            .eq("id", existingCamera.id)
            .select()
            .single();
          if (data) {
            results.push(data);
            if (cam.local_id) localToCloud[cam.local_id] = data.id;
          }
          if (error) console.error("Camera update error:", error.message);
        } else {
          // No existing record — only NVR rows and explicitly-added cameras
          // (kind === "NVR" or rows the user added through "Add Camera"
          // / "NVR_ADD") should be inserted. Plain discovery payloads with
          // no rtsp_url and no NVR kind are dropped to prevent the
          // registry from being polluted by background scans.
          const isNvrChannelOrUserAdded =
            (cam.kind || "CAMERA") === "NVR" ||
            !!parentCloudId ||
            !!maskedUrl;
          if (!isNvrChannelOrUserAdded) {
            console.warn(
              `[registry-protection] Skipped insert of unapproved discovered device "${cam.name}" (no rtsp_url, no NVR parent)`
            );
            continue;
          }

          const cameraStatus = normalizeCameraStatus(cam.status, !!maskedUrl);
          const { data, error } = await sb
            .from("cameras")
            .insert({
              tenant_id: gwAuth.tenant_id,
              gateway_id: gwAuth.gateway_id,
              name: cam.name,
              type: cam.type || "RTSP",
              kind: cam.kind || "CAMERA",
              parent_camera_id: parentCloudId,
              vendor: cam.vendor || null,
              model: cam.model || null,
              mac: cam.mac || null,
              serial: cam.serial || null,
              channel_number: cam.channel_number ?? null,
              substream_url: maskedSub,
              ip: cam.ip || null,
              port: cam.port || 80,
              rtsp_url: maskedUrl,
              status: cameraStatus,
              resolution: cam.resolution || null,
              fps: cam.fps || null,
              xaddr: cam.xaddr || null,
              last_seen_at: cameraStatus === "ONLINE" ? new Date().toISOString() : null,
            })
            .select()
            .single();
          if (data) {
            results.push(data);
            if (cam.local_id) localToCloud[cam.local_id] = data.id;
          }
          if (error) console.error("Camera insert error:", error.message);
        }
      }

      return json({ synced: results.length, cameras: results });
    }

    // ========================
    // CAMERA LIST BY GATEWAY (UI queries gateway cameras)
    // ========================
    const gwCamerasMatch = path.match(/^\/gateways\/([^/]+)\/cameras$/);
    if (gwCamerasMatch && method === "GET") {
      const gwId = gwCamerasMatch[1];
      const tenant_id = url.searchParams.get("tenant_id");
      const tErr = enforceUiTenant(tenant_id);
      if (tErr) return tErr;

      const { data, error } = await sb
        .from("cameras")
        .select("*")
        .eq("gateway_id", gwId)
        .eq("tenant_id", tenant_id)
        .order("created_at", { ascending: false });
      if (error) return err(error.message, 500);
      return json(data);
    }

    return err("Not found", 404);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Internal error";
    return err(message, 500);
  }
});
