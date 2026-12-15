import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const inUse = () =>
    new Response(
      JSON.stringify({ error: "This email is already in use. Please use a different email address for the free test." }),
      { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );

  try {
    const body = await req.json();
    const full_name = typeof body?.full_name === "string" ? body.full_name.trim() : "";
    // The sign-in service keeps emails in lower case: compare them that way.
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!full_name || !email) {
      return new Response(JSON.stringify({ error: "full_name and email required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Generate random password for trial user
    const password = crypto.randomUUID() + "Aa1!";
    const companyName = `Trial - ${full_name} - ${Date.now()}`;

    // Check if email already exists
    const { data: { users } } = await admin.auth.admin.listUsers({ perPage: 1000, page: 1 });
    const existingUser = users?.find((u: any) => (u.email ?? "").toLowerCase() === email);
    if (existingUser) return inUse();

    // Create user via admin API with auto-confirm
    const { data: userData, error: userErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name,
        company_name: companyName,
        is_trial: true,
      },
    });

    // The list above is one page; the sign-in service itself knows every email.
    if (userErr && ((userErr as { code?: string }).code === "email_exists" || /already (been )?registered/i.test(userErr.message ?? ""))) {
      return inUse();
    }
    if (userErr) throw userErr;

    const userId = userData.user.id;

    // Mark the tenant as trial (the trigger handle_new_user already created it)
    const { data: profile } = await admin
      .from("profiles")
      .select("tenant_id")
      .eq("id", userId)
      .single();

    if (profile?.tenant_id) {
      await admin
        .from("tenants")
        .update({
          is_trial: true,
          trial_started_at: new Date().toISOString(),
          trial_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        })
        .eq("id", profile.tenant_id);
    }

    // Get current tenant_id for response
    const { data: finalProfile } = await admin
      .from("profiles")
      .select("tenant_id")
      .eq("id", userId)
      .single();

    // Sign in the user to get a session
    const anonClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
      email,
      password,
    });

    if (signInErr) throw signInErr;

    return new Response(
      JSON.stringify({
        session: signInData.session,
        tenant_id: finalProfile?.tenant_id,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    console.error("trial-signup error:", err);
    return new Response(
      JSON.stringify({ error: err.message || "Internal error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
