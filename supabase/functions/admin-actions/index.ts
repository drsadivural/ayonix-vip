import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  // Authenticate caller
  const authHeader = req.headers.get("authorization");
  if (!authHeader) return json({ error: "Unauthorized" }, 401);
  const token = authHeader.replace("Bearer ", "");
  const { data: { user: caller } } = await sb.auth.getUser(token);
  if (!caller) return json({ error: "Invalid token" }, 401);
  const second = await secondStep(authHeader);
  if (second) return json({ error: second.error, code: second.code }, second.status);

  // Get caller profile
  const { data: callerProfile } = await sb
    .from("profiles")
    .select("tenant_id, is_platform_admin, email, full_name")
    .eq("id", caller.id)
    .single();

  const { data: callerRole } = await sb
    .from("user_roles")
    .select("role")
    .eq("user_id", caller.id)
    .single();

  const isPlatformAdmin = callerProfile?.is_platform_admin === true;
  const isAdmin = callerRole?.role === "admin";
  const callerTenantId = callerProfile?.tenant_id || "";

  async function writeAuditLog(action: string, entityType: string, entityId: string, oldValue: unknown, newValue: unknown, tenantContext: string) {
    await sb.from("admin_audit_logs").insert({
      actor_id: caller!.id,
      actor_email: callerProfile?.email || "",
      actor_role: isPlatformAdmin ? "super_admin" : (callerRole?.role || "viewer"),
      action,
      entity_type: entityType,
      entity_id: entityId,
      old_value: oldValue as any,
      new_value: newValue as any,
      tenant_context: tenantContext,
    });
  }

  try {
    const body = await req.json();
    const { action } = body;

    // ============ REASSIGN USER TENANT ============
    if (action === "reassign_user_tenant") {
      if (!isPlatformAdmin) return json({ error: "Super Admin access required" }, 403);
      const { user_id, new_tenant_id } = body;
      if (!user_id || !new_tenant_id) return json({ error: "user_id and new_tenant_id required" }, 400);

      // Get current profile
      const { data: profile } = await sb.from("profiles").select("tenant_id, full_name, email").eq("id", user_id).single();
      if (!profile) return json({ error: "User not found" }, 404);

      // Verify target tenant exists
      const { data: tenant } = await sb.from("tenants").select("id, company_name").eq("id", new_tenant_id).single();
      if (!tenant) return json({ error: "Target tenant not found" }, 404);

      const oldTenantId = profile.tenant_id;

      // Update user's tenant
      const { error } = await sb.from("profiles").update({ tenant_id: new_tenant_id }).eq("id", user_id);
      if (error) return json({ error: error.message }, 500);

      await writeAuditLog("user_tenant_reassigned", "user", user_id,
        { tenant_id: oldTenantId },
        { tenant_id: new_tenant_id, tenant_name: tenant.company_name },
        new_tenant_id
      );

      return json({ ok: true });
    }

    // ============ MOVE ENROLLMENTS TO TENANT ============
    if (action === "move_enrollments") {
      if (!isPlatformAdmin) return json({ error: "Super Admin access required" }, 403);
      const { person_ids, new_tenant_id } = body;
      if (!person_ids?.length || !new_tenant_id) return json({ error: "person_ids and new_tenant_id required" }, 400);

      // Verify target tenant
      const { data: tenant } = await sb.from("tenants").select("id, company_name").eq("id", new_tenant_id).single();
      if (!tenant) return json({ error: "Target tenant not found" }, 404);

      // Batch process in chunks to avoid URL length limits
      const BATCH_SIZE = 30;
      let movedCount = 0;
      let oldTenantId = "";

      console.log(`[move_enrollments] Moving ${person_ids.length} persons to tenant ${new_tenant_id}`);

      for (let i = 0; i < person_ids.length; i += BATCH_SIZE) {
        const batch = person_ids.slice(i, i + BATCH_SIZE);
        console.log(`[move_enrollments] Processing batch ${i / BATCH_SIZE + 1}, size ${batch.length}`);

        // Get old tenant from first batch
        if (i === 0) {
          const { data: firstPerson, error: fpErr } = await sb.from("persons").select("tenant_id").in("id", batch).limit(1).maybeSingle();
          console.log(`[move_enrollments] First person lookup:`, firstPerson, fpErr?.message);
          oldTenantId = firstPerson?.tenant_id || "";
        }

        // Update persons
        const { error: e1, count: c1 } = await sb.from("persons").update({ tenant_id: new_tenant_id }).in("id", batch);
        console.log(`[move_enrollments] Persons updated: count=${c1}, error=${e1?.message}`);
        if (e1) return json({ error: e1.message }, 500);

        // Update face_embeddings, and the camera faces they learned
        await sb.from("face_embeddings").update({ tenant_id: new_tenant_id }).in("person_id", batch);
        await sb.from("face_captures").update({ tenant_id: new_tenant_id }).in("person_id", batch);

        // Update enrollment_images
        await sb.from("enrollment_images").update({ tenant_id: new_tenant_id }).in("person_id", batch);

        // Update verification_logs
        await sb.from("verification_logs").update({ tenant_id: new_tenant_id }).in("person_id", batch);

        // Update event_logs
        await sb.from("event_logs").update({ tenant_id: new_tenant_id }).in("person_id", batch);

        movedCount += batch.length;
      }

      console.log(`[move_enrollments] Done. Moved ${movedCount} persons.`);

      await writeAuditLog("enrollments_moved", "person", person_ids.slice(0, 10).join(","),
        { tenant_id: oldTenantId, count: person_ids.length },
        { tenant_id: new_tenant_id, tenant_name: tenant.company_name },
        new_tenant_id
      );

      return json({ ok: true, moved: movedCount });
    }

    // ============ UPDATE USER DATA ============
    if (action === "update_user") {
      const { user_id, full_name, email, password, status } = body;
      if (!user_id) return json({ error: "user_id required" }, 400);

      // Authorization: super admin can edit anyone; admin can edit own tenant only
      if (!isPlatformAdmin) {
        if (!isAdmin) return json({ error: "Admin access required" }, 403);
        const { data: targetProfile } = await sb.from("profiles").select("tenant_id").eq("id", user_id).single();
        if (!targetProfile || targetProfile.tenant_id !== callerTenantId) {
          return json({ error: "Cannot edit users outside your tenant" }, 403);
        }
      }

      // Get old values
      const { data: oldProfile } = await sb.from("profiles").select("*").eq("id", user_id).single();
      if (!oldProfile) return json({ error: "User not found" }, 404);

      const changes: Record<string, unknown> = {};
      const oldValues: Record<string, unknown> = {};

      // Update profile fields
      const profileUpdate: Record<string, unknown> = {};
      if (full_name !== undefined && full_name !== oldProfile.full_name) {
        profileUpdate.full_name = full_name;
        oldValues.full_name = oldProfile.full_name;
        changes.full_name = full_name;
      }
      if (status !== undefined && status !== oldProfile.status) {
        profileUpdate.status = status;
        oldValues.status = oldProfile.status;
        changes.status = status;
      }

      if (Object.keys(profileUpdate).length > 0) {
        const { error } = await sb.from("profiles").update(profileUpdate).eq("id", user_id);
        if (error) return json({ error: error.message }, 500);
      }

      // Update email via auth admin API
      if (email !== undefined && email !== oldProfile.email) {
        const { error } = await sb.auth.admin.updateUserById(user_id, { email });
        if (error) return json({ error: error.message }, 400);
        // Also update profile email
        await sb.from("profiles").update({ email }).eq("id", user_id);
        oldValues.email = oldProfile.email;
        changes.email = email;
      }

      // Update password via auth admin API
      if (password) {
        const { error } = await sb.auth.admin.updateUserById(user_id, { password });
        if (error) return json({ error: error.message }, 400);
        changes.password = "[reset]";
      }

      if (Object.keys(changes).length > 0) {
        await writeAuditLog("user_data_updated", "user", user_id, oldValues, changes, oldProfile.tenant_id || "");
      }

      return json({ ok: true, changes });
    }

    // ============ ACTIVATE MODEL ============
    if (action === "activate_model") {
      const { model_id, scope_type, scope_id } = body;
      if (!model_id) return json({ error: "model_id required" }, 400);

      const effectiveScope = scope_type || "global";
      const effectiveScopeId = scope_id || "";

      // Authorization
      if (effectiveScope === "global" && !isPlatformAdmin) {
        return json({ error: "Super Admin required for global model changes" }, 403);
      }
      if (effectiveScope === "tenant") {
        if (!isPlatformAdmin && (!isAdmin || effectiveScopeId !== callerTenantId)) {
          return json({ error: "Cannot manage model for other tenants" }, 403);
        }
      }

      // Verify model exists and is not deprecated
      const { data: model } = await sb.from("model_registry").select("*").eq("id", model_id).single();
      if (!model) return json({ error: "Model not found" }, 404);
      if (model.status === "deprecated") return json({ error: "Cannot activate a deprecated model" }, 400);

      // Get old assignment
      const { data: oldAssignment } = await sb.from("model_assignments")
        .select("*, model_registry(model_name, version)")
        .eq("scope_type", effectiveScope)
        .eq("scope_id", effectiveScopeId)
        .eq("task_type", model.task_type)
        .single();

      // Upsert assignment
      const { error } = await sb.from("model_assignments").upsert({
        scope_type: effectiveScope,
        scope_id: effectiveScopeId,
        task_type: model.task_type,
        model_id,
        active: true,
        assigned_by: caller.id,
        assigned_at: new Date().toISOString(),
      }, { onConflict: "scope_type,scope_id,task_type" });

      if (error) return json({ error: error.message }, 500);

      // Update model statuses
      await sb.from("model_registry").update({ status: "active" }).eq("id", model_id);

      await writeAuditLog("model_activated", "model", model_id,
        { old_model: oldAssignment ? (oldAssignment as any).model_registry?.model_name : null },
        { model_name: model.model_name, version: model.version, scope: effectiveScope, scope_id: effectiveScopeId },
        effectiveScopeId || callerTenantId
      );

      return json({ ok: true });
    }

    // ============ UPDATE MENU VISIBILITY ============
    if (action === "update_menu_visibility") {
      const { items, scope_type, scope_id } = body;
      if (!items || !Array.isArray(items)) return json({ error: "items array required" }, 400);

      const effectiveScope = scope_type || "global";
      const effectiveScopeId = scope_id || "";

      if (effectiveScope === "global" && !isPlatformAdmin) {
        return json({ error: "Super Admin required for global menu changes" }, 403);
      }
      if (effectiveScope === "tenant") {
        if (!isPlatformAdmin && (!isAdmin || effectiveScopeId !== callerTenantId)) {
          return json({ error: "Cannot manage menu for other tenants" }, 403);
        }
      }

      for (const item of items) {
        await sb.from("menu_visibility").upsert({
          menu_item: item.menu_item,
          visibility_scope: effectiveScope,
          scope_id: effectiveScopeId,
          visible: item.visible,
          display_order: item.display_order || 0,
          updated_by: caller.id,
          created_by: caller.id,
        }, { onConflict: "menu_item,visibility_scope,scope_id" });
      }

      await writeAuditLog("menu_visibility_updated", "menu", effectiveScope,
        {},
        { items: items.map((i: any) => ({ menu_item: i.menu_item, visible: i.visible })), scope: effectiveScope, scope_id: effectiveScopeId },
        effectiveScopeId || callerTenantId
      );

      return json({ ok: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err: any) {
    return json({ error: err.message }, 500);
  }
});
