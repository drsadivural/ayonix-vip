import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Session } from "@supabase/supabase-js";

export type AppRole = "admin" | "operator" | "viewer";

export type Permission =
  | "view_dashboard"
  | "manage_cameras"
  | "view_cameras"
  | "manage_enrollment"
  | "view_enrollment"
  | "run_verification"
  | "view_events"
  | "manage_settings"
  | "manage_users"
  | "manage_billing"
  | "manage_integrations"
  | "view_audit"
  | "admin_tenants"
  | "admin_platform";

const ROLE_PERMISSIONS: Record<AppRole, Permission[]> = {
  admin: [
    "view_dashboard", "manage_cameras", "view_cameras", "manage_enrollment",
    "view_enrollment", "run_verification", "view_events", "manage_settings",
    "manage_users", "manage_billing", "manage_integrations", "view_audit",
    "admin_tenants", "admin_platform",
  ],
  operator: [
    "view_dashboard", "view_cameras", "manage_cameras", "view_enrollment",
    "manage_enrollment", "run_verification", "view_events",
  ],
  viewer: [
    "view_dashboard", "view_events", "view_cameras", "view_enrollment",
  ],
};

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarUrl?: string;
  status: string;
  role: AppRole;
  tenantId: string | null;
  isPlatformAdmin: boolean;
  isTrial: boolean;
}

interface AuthContextValue {
  user: UserProfile | null;
  session: Session | null;
  currentRole: AppRole;
  loading: boolean;
  login: (email: string, password: string) => Promise<{ error?: string }>;
  signup: (email: string, password: string, fullName: string, companyName: string) => Promise<{ error?: string }>;
  logout: () => Promise<void>;
  hasPermission: (p: Permission) => boolean;
  isPlatformAdmin: boolean;
  isTrial: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchProfile = useCallback(async (userId: string) => {
    try {
      const [profileRes, roleRes] = await Promise.all([
        supabase.from("profiles").select("*").eq("id", userId).single(),
        supabase.from("user_roles").select("role").eq("user_id", userId).single(),
      ]);

      if (profileRes.data) {
        const p = profileRes.data as any;
        // Check if tenant is trial
        let isTrial = false;
        if (p.tenant_id) {
          const { data: tenantData } = await (supabase as any)
            .from("tenants")
            .select("is_trial")
            .eq("id", p.tenant_id)
            .single();
          isTrial = tenantData?.is_trial ?? false;
        }
        setUserProfile({
          id: p.id,
          email: p.email,
          fullName: p.full_name,
          avatarUrl: p.avatar_url ?? undefined,
          status: p.status,
          role: (roleRes.data?.role as AppRole) ?? "viewer",
          tenantId: p.tenant_id ?? null,
          isPlatformAdmin: p.is_platform_admin ?? false,
          isTrial,
        });
      }
    } catch {
      console.error("Failed to fetch profile");
    }
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (_event, sess) => {
        setSession(sess);
        if (sess?.user) {
          setTimeout(() => fetchProfile(sess.user.id), 0);
        } else {
          setUserProfile(null);
        }
        setLoading(false);
      }
    );

    supabase.auth.getSession().then(({ data: { session: s } }) => {
      setSession(s);
      if (s?.user) {
        fetchProfile(s.user.id);
      }
      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, [fetchProfile]);

  const currentRole = userProfile?.role ?? "viewer";
  const isPlatformAdmin = userProfile?.isPlatformAdmin ?? false;
  const isTrial = userProfile?.isTrial ?? false;

  const hasPermission = useCallback(
    (p: Permission) => {
      // Platform admins have all permissions
      if (isPlatformAdmin) return true;
      return ROLE_PERMISSIONS[currentRole]?.includes(p) ?? false;
    },
    [currentRole, isPlatformAdmin]
  );

  const login = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error: error.message };
    return {};
  }, []);

  const signup = useCallback(async (email: string, password: string, fullName: string, companyName: string) => {
    // Check company name availability first
    if (companyName) {
      const { data: available, error: rpcError } = await (supabase.rpc as any)(
        "check_tenant_name_available",
        { p_company_name: companyName }
      );
      if (rpcError) return { error: rpcError.message };
      if (available === false) {
        return { error: "Existing tenant found. Use your username and password." };
      }
    }

    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: window.location.origin,
        data: {
          full_name: fullName,
          company_name: companyName,
        },
      },
    });
    if (error) return { error: error.message };
    return {};
  }, []);

  const logout = useCallback(async () => {
    // If trial user, mark tenant as expired
    if (isTrial) {
      try {
        const { data: { session: s } } = await supabase.auth.getSession();
        if (s?.access_token) {
          await supabase.functions.invoke("trial-cleanup", {
            body: { action: "mark_expired" },
          });
        }
      } catch {}
      sessionStorage.removeItem("ayonix_trial");
      sessionStorage.removeItem("ayonix_trial_token");
    }
    await supabase.auth.signOut();
    setUserProfile(null);
    setSession(null);
    window.location.href = "/login";
  }, [isTrial]);

  return (
    <AuthContext.Provider value={{
      user: userProfile,
      session,
      currentRole,
      loading,
      login,
      signup,
      logout,
      hasPermission,
      isPlatformAdmin,
      isTrial,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be inside AuthProvider");
  return ctx;
};
