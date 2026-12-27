import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { isServiceUnreachable } from "@/lib/authErrors";
import type { Session } from "@supabase/supabase-js";

/**
 * The roles a person can hold in a company. What each may do is decided by
 * the server (role_permissions in the database); the table below is only
 * what the console assumes until the server has answered.
 */
export type AppRole =
  | "admin" | "site_admin" | "supervisor" | "operator" | "investigator" | "viewer" | "support" | "distributor_admin";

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
  | "manage_sites"
  | "manage_watchlists"
  | "approve_enrollment"
  | "biometric_search"
  | "review_matches"
  | "act_alerts"
  | "manage_alert_rules"
  | "view_incidents"
  | "manage_incidents"
  | "export_evidence"
  | "view_reports"
  | "view_system_health"
  | "manage_edge"
  | "manage_license"
  | "use_copilot"
  | "manage_security"
  | "admin_tenants"
  | "admin_platform";

// As role_permissions() in the database (20261229100000_enterprise_foundation.sql);
// tests/integration/foundation.itest.ts fails if the two drift apart. The
// server's answer replaces this once the profile has loaded, and the server
// enforces it whatever the console believes. The two admin_* entries are the
// console's own (platform pages), not part of a company's matrix.
export const ROLE_PERMISSIONS: Record<AppRole, Permission[]> = {
  admin: [
    "view_dashboard", "view_cameras", "manage_cameras", "view_enrollment", "manage_enrollment",
    "run_verification", "view_events", "manage_settings", "manage_users", "manage_billing",
    "manage_integrations", "view_audit", "manage_sites", "manage_watchlists", "biometric_search",
    "review_matches", "act_alerts", "manage_alert_rules", "view_incidents", "manage_incidents",
    "export_evidence", "view_reports", "view_system_health", "manage_edge", "manage_license", "use_copilot",
    "approve_enrollment", "manage_security", "admin_tenants", "admin_platform",
  ],
  site_admin: [
    "view_dashboard", "view_cameras", "manage_cameras", "view_enrollment", "manage_enrollment",
    "run_verification", "view_events", "manage_settings", "manage_integrations", "view_audit", "manage_sites",
    "manage_watchlists", "biometric_search", "review_matches", "act_alerts", "manage_alert_rules",
    "view_incidents", "manage_incidents", "export_evidence", "view_reports", "view_system_health",
    "manage_edge", "use_copilot", "approve_enrollment",
  ],
  supervisor: [
    "view_dashboard", "view_cameras", "view_enrollment", "manage_enrollment", "run_verification",
    "view_events", "view_audit", "manage_watchlists", "biometric_search", "review_matches", "act_alerts",
    "manage_alert_rules", "view_incidents", "manage_incidents", "export_evidence", "view_reports",
    "view_system_health", "use_copilot", "approve_enrollment",
  ],
  operator: [
    "view_dashboard", "view_cameras", "manage_cameras", "view_enrollment", "manage_enrollment",
    "run_verification", "view_events", "manage_watchlists", "review_matches", "act_alerts", "view_incidents",
    "manage_incidents",
  ],
  investigator: [
    "view_dashboard", "view_cameras", "view_enrollment", "run_verification", "view_events", "biometric_search",
    "review_matches", "view_incidents", "manage_incidents", "export_evidence", "view_reports",
  ],
  viewer: [
    "view_dashboard", "view_cameras", "view_enrollment", "view_events", "view_incidents",
  ],
  support: [
    "view_dashboard", "view_cameras", "manage_cameras", "manage_settings", "manage_integrations", "view_audit",
    "view_system_health", "manage_edge",
  ],
  distributor_admin: [
    "view_dashboard", "manage_users", "manage_license", "view_system_health",
  ],
};

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarUrl?: string;
  status: string;
  role: AppRole;
  /** What the server says this person may do; null until it has answered (or on an older server). */
  permissions: Permission[] | null;
  tenantId: string | null;
  isPlatformAdmin: boolean;
  isTrial: boolean;
}

interface AuthContextValue {
  user: UserProfile | null;
  session: Session | null;
  currentRole: AppRole;
  loading: boolean;
  /** `unreachable`: the sign-in service never answered, so the credentials were not checked. */
  login: (email: string, password: string) => Promise<{ error?: string; unreachable?: boolean }>;
  signup: (email: string, password: string, fullName: string, companyName: string) => Promise<{ error?: string; unreachable?: boolean }>;
  logout: () => Promise<void>;
  hasPermission: (p: Permission) => boolean;
  isPlatformAdmin: boolean;
  isTrial: boolean;
  /**
   * True once the profile fetch has settled (successfully or not). `loading`
   * only covers the session, which resolves before the profile does — so
   * `isTrial`, `isPlatformAdmin` and `currentRole` all read as their defaults
   * in between. Guards that branch on those must wait for this instead.
   */
  profileLoaded: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileLoaded, setProfileLoaded] = useState(false);
  // Which user the currently-held profile belongs to, so a user switch can be
  // told apart from a token refresh.
  const loadedProfileUserId = useRef<string | null>(null);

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
        // The server's own answer about what this role may do. An older
        // server has no such function: the table above stands in.
        let permissions: Permission[] | null = null;
        try {
          const { data: mine } = await (supabase as any).rpc("my_permissions");
          const row = Array.isArray(mine) ? mine[0] : mine;
          if (row && Array.isArray(row.permissions)) permissions = row.permissions as Permission[];
        } catch {
          permissions = null;
        }
        setUserProfile({
          id: p.id,
          email: p.email,
          fullName: p.full_name,
          avatarUrl: p.avatar_url ?? undefined,
          status: p.status,
          role: (roleRes.data?.role as AppRole) ?? "viewer",
          permissions,
          tenantId: p.tenant_id ?? null,
          isPlatformAdmin: p.is_platform_admin ?? false,
          isTrial,
        });
      }
    } catch {
      console.error("Failed to fetch profile");
    } finally {
      // Settle either way — a failed profile fetch must not leave guards
      // waiting on this forever.
      loadedProfileUserId.current = userId;
      setProfileLoaded(true);
    }
  }, []);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      async (event, sess) => {
        // A password reset link that came back to some other page (the auth
        // service falls back to the site's address): finish it where the new
        // password is chosen, not inside the console.
        if (event === "PASSWORD_RECOVERY" && window.location.pathname !== "/reset-password") {
          window.location.replace("/reset-password");
          return;
        }
        setSession(sess);
        if (sess?.user) {
          // Only re-open the loading window when this is a different user than
          // the profile we already hold. TOKEN_REFRESHED fires with the same
          // user and must not flash the guard fallback.
          if (loadedProfileUserId.current !== sess.user.id) {
            setProfileLoaded(false);
          }
          setTimeout(() => fetchProfile(sess.user.id), 0);
        } else {
          setUserProfile(null);
          loadedProfileUserId.current = null;
          setProfileLoaded(true);
        }
        setLoading(false);
      }
    );

    supabase.auth.getSession().then(({ data: { session: s } }) => {
      setSession(s);
      if (s?.user) {
        fetchProfile(s.user.id);
      } else {
        setProfileLoaded(true);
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
      const fallback = ROLE_PERMISSIONS[currentRole] ?? [];
      // Platform pages are not in the server's company matrix.
      if (p === "admin_tenants" || p === "admin_platform") return fallback.includes(p);
      const granted = userProfile?.permissions;
      return granted ? granted.includes(p) : fallback.includes(p);
    },
    [currentRole, isPlatformAdmin, userProfile?.permissions]
  );

  const login = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { error: error.message, unreachable: isServiceUnreachable(error) };
    return {};
  }, []);

  const signup = useCallback(async (email: string, password: string, fullName: string, companyName: string) => {
    // Check company name availability first
    if (companyName) {
      const { data: available, error: rpcError } = await (supabase.rpc as any)(
        "check_tenant_name_available",
        { p_company_name: companyName }
      );
      if (rpcError) return { error: rpcError.message, unreachable: isServiceUnreachable(rpcError) };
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
    if (error) return { error: error.message, unreachable: isServiceUnreachable(error) };
    return {};
  }, []);

  const logout = useCallback(async () => {
    // If trial user, mark tenant as expired
    if (isTrial) {
      try {
        const { data: { session: s } } = await supabase.auth.getSession();
        if (s?.access_token) {
          await invokeFunction("trial-cleanup", {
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
      profileLoaded,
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
