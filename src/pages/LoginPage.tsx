import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { Navigate } from "react-router-dom";
import { Eye, EyeOff, Building2, Rocket } from "lucide-react";
import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { isServiceUnreachable } from "@/lib/authErrors";

export default function LoginPage() {
  const { login, signup, session, loading } = useAuth();
  const { t } = useI18n();
  const [isSignup, setIsSignup] = useState(false);
  const [isTrialMode, setIsTrialMode] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  if (!loading && session) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    if (isSignup) {
      if (!companyName.trim()) {
        setError(t("errors.requiredField"));
        setBusy(false);
        return;
      }
      const res = await signup(email, password, fullName, companyName.trim());
      if (res.error) setError(res.unreachable ? t("auth.serviceUnreachable") : res.error);
      else setInfo(t("auth.checkEmail"));
    } else {
      const res = await login(email, password);
      if (res.error) setError(res.unreachable ? t("auth.serviceUnreachable") : res.error);
    }
    setBusy(false);
  };

  const handleTrialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);

    try {
      const { data, error: fnErr } = await invokeFunction("trial-signup", {
        body: { full_name: fullName, email },
      });

      if (fnErr) {
        setError(isServiceUnreachable(fnErr) ? t("auth.serviceUnreachable") : fnErr.message || "Failed to start trial");
        setBusy(false);
        return;
      }

      if (data?.error) {
        setError(data.error);
        setBusy(false);
        return;
      }

      if (data?.session) {
        // Set the session in supabase client
        await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        // Store trial flag for cleanup
        sessionStorage.setItem("ayonix_trial", "true");
        sessionStorage.setItem("ayonix_trial_token", data.session.access_token);
      }
    } catch (err: any) {
      setError(isServiceUnreachable(err) ? t("auth.serviceUnreachable") : err.message || "Failed to start trial");
    }
    setBusy(false);
  };

  const switchToTrial = () => {
    setIsTrialMode(true);
    setIsSignup(false);
    setError("");
    setInfo("");
  };

  const switchToLogin = () => {
    setIsTrialMode(false);
    setError("");
    setInfo("");
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      {/* The login screen renders outside AppLayout, so it never had the top
          bar's theme switcher. That made this — the first screen anyone sees —
          the one place with no way to change the theme. */}
      <div className="absolute top-4 end-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-sm space-y-8">
        <div className="text-center space-y-2">
          <BrandLogo size={64} className="mx-auto" />
          <h1 className="text-3xl font-display tracking-widest text-foreground uppercase">Ayonix</h1>
          <p className="text-xs text-muted-foreground tracking-wide">
            {isTrialMode
              ? "Start your free test — no password needed"
              : isSignup
              ? t("auth.createAccount")
              : t("auth.login")}
          </p>
        </div>

        {isTrialMode ? (
          <form onSubmit={handleTrialSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="trial-name" className="text-xs text-muted-foreground tracking-wide">
                Full Name <span className="text-destructive">*</span>
              </Label>
              <Input
                id="trial-name"
                name="name"
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="John Smith"
                required
                className="bg-card border-border"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="trial-email" className="text-xs text-muted-foreground tracking-wide">
                Email Address <span className="text-destructive">*</span>
              </Label>
              <Input
                id="trial-email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                className="bg-card border-border"
              />
            </div>

            {error && <p className="text-xs text-destructive">{error}</p>}
            {info && <p className="text-xs text-success">{info}</p>}

            <Button type="submit" className="w-full" disabled={busy}>
              <Rocket className="w-4 h-4 mr-2" />
              {busy ? "Starting trial..." : "Start Free Test"}
            </Button>

            <p className="text-center text-10 text-muted-foreground">
              Your data will be isolated and available only to you during the session.
              Data is kept for 30 days for review, then automatically deleted.
            </p>
          </form>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {isSignup && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="company" className="text-xs text-muted-foreground tracking-wide">
                    {t("auth.companyName")} <span className="text-destructive">*</span>
                  </Label>
                  <div className="relative">
                    <Building2 className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <Input id="company" name="organization" autoComplete="organization" value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme Corporation" required className="bg-card border-border ps-10" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="name" className="text-xs text-muted-foreground tracking-wide">{t("auth.fullName")}</Label>
                  <Input id="name" name="name" autoComplete="name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Alexandra Noir" required className="bg-card border-border" />
                </div>
              </>
            )}
            <div className="space-y-2">
              <Label htmlFor="email" className="text-xs text-muted-foreground tracking-wide">{t("auth.email")}</Label>
              <Input id="email" name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@ayonix.com" required className="bg-card border-border" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password" className="text-xs text-muted-foreground tracking-wide">{t("auth.password")}</Label>
              <div className="relative">
                <Input id="password" name="password" type={showPw ? "text" : "password"} autoComplete={isSignup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required minLength={6} className="bg-card border-border pe-10" />
                <button type="button" aria-label={showPw ? "Hide password" : "Show password"} onClick={() => setShowPw(!showPw)} className="absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && <p className="text-xs text-destructive">{error}</p>}
            {info && <p className="text-xs text-success">{info}</p>}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? t("common.loading") : isSignup ? t("auth.createAccount") : t("auth.login")}
            </Button>
          </form>
        )}

        {!isTrialMode && (
          <div className="space-y-3">
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-background px-2 text-muted-foreground">or</span>
              </div>
            </div>
            <Button
              variant="outline"
              className="w-full border-primary/30 text-primary hover:bg-primary/5"
              onClick={switchToTrial}
            >
              <Rocket className="w-4 h-4 mr-2" />
              Free Test — No Account Needed
            </Button>
          </div>
        )}

        <p className="text-center text-xs text-muted-foreground">
          {isTrialMode ? (
            <>
              Already have an account?{" "}
              <button onClick={switchToLogin} className="text-primary hover:underline">
                {t("auth.login")}
              </button>
            </>
          ) : (
            <>
              {isSignup ? t("auth.alreadyHaveAccount") : t("auth.dontHaveAccount")}{" "}
              <button onClick={() => { setIsSignup(!isSignup); setError(""); setInfo(""); }} className="text-primary hover:underline">
                {isSignup ? t("auth.login") : t("auth.signup")}
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
