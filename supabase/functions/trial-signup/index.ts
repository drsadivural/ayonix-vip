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

  try {
    const { full_name, email } = await req.json();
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

    // Check if user already exists
    const { data: existingUsers } = await admin.auth.admin.listUsers({ perPage: 1, page: 1 });
    // Use a more targeted approach - try to get user by email
    const { data: userByEmail } = await admin.rpc("check_email_exists_for_trial", { p_email: email }).maybeSingle();
    
    // Try creating user first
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

    let userId: string;
    let needsNewTenant = true;

    if (userErr) {
      if (userErr.message?.includes("already been registered")) {
        // User exists - find them, create a new trial tenant, and update their profile
        const { data: { users } } = await admin.auth.admin.listUsers({ perPage: 1000, page: 1 });
        const existingUser = users?.find((u: any) => u.email === email);
        if (!existingUser) {
          return new Response(
            JSON.stringify({ error: "Could not find existing user. Please try again." }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
        userId = existingUser.id;

        // Update password so we can sign them in
        await admin.auth.admin.updateUser(userId, { password });

        // Create a new trial tenant
        const newTenantId = crypto.randomUUID();
        const normalizedName = companyName.toLowerCase().replace(/\s+/g, " ").trim();
        await admin
          .from("tenants")
          .insert({
            id: newTenantId,
            company_name: companyName,
            normalized_company_name: normalizedName,
            created_by: userId,
            is_trial: true,
            trial_started_at: new Date().toISOString(),
            trial_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          });

        // Update profile to point to new trial tenant
        await admin
          .from("profiles")
          .update({ tenant_id: newTenantId, full_name })
          .eq("id", userId);

        needsNewTenant = false;
      } else {
        throw userErr;
      }
    } else {
      userId = userData.user.id;
    }

    if (needsNewTenant) {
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
