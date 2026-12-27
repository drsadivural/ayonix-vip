import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { secondStep } from "../_shared/mfa.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const ROLES = ["admin", "operator", "viewer"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  try {
    // Extract caller identity from JWT (already verified by Supabase gateway)
    const authHeader = req.headers.get("authorization");
    if (!authHeader) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const token = authHeader.replace("Bearer ", "");
    const { data: { user: caller } } = await sb.auth.getUser(token);
    if (!caller) {
      return new Response(JSON.stringify({ error: "Invalid token" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const second = await secondStep(authHeader);
    if (second) {
      return new Response(JSON.stringify({ error: second.error, code: second.code }), {
        status: second.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check caller is admin
    const { data: roleData } = await sb
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .single();

    const { data: callerProfile } = await sb
      .from("profiles")
      .select("tenant_id, is_platform_admin")
      .eq("id", caller.id)
      .single();

    if (roleData?.role !== "admin" && !callerProfile?.is_platform_admin) {
      return new Response(JSON.stringify({ error: "Admin access required" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { email, password, full_name, role } = await req.json();
    if (!email || !password || !full_name) {
      return new Response(
        JSON.stringify({ error: "email, password, full_name required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    if (role !== undefined && role !== null && !ROLES.includes(role)) {
      return new Response(
        JSON.stringify({ error: `role must be one of: ${ROLES.join(", ")}` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Create the user via the admin API. Nothing about a company goes in the
    // metadata: it is what a person signing up themselves controls, so the
    // sign-up trigger (handle_new_user) never takes a tenant from it. The
    // company and role are assigned below, here, with the service role.
    const { data, error } = await sb.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name },
    });

    if (error || !data.user) {
      return new Response(JSON.stringify({ error: error?.message ?? "Could not create the user" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // The new user joins the caller's company. If either step fails, undo
    // the user rather than leave one with no company, or the wrong role.
    const undo = async (message: string) => {
      await sb.auth.admin.deleteUser(data.user!.id);
      return new Response(JSON.stringify({ error: message }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    };

    if (callerProfile?.tenant_id) {
      const { error: tenantError } = await sb
        .from("profiles")
        .update({ tenant_id: callerProfile.tenant_id })
        .eq("id", data.user.id);
      if (tenantError) return await undo(`Could not add the user to your company: ${tenantError.message}`);
    }

    // The default role is viewer.
    if (role && role !== "viewer") {
      const { error: roleError } = await sb
        .from("user_roles")
        .update({ role })
        .eq("user_id", data.user.id);
      if (roleError) return await undo(`Could not set the user's role: ${roleError.message}`);
    }

    return new Response(
      JSON.stringify({ ok: true, user_id: data.user.id }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
