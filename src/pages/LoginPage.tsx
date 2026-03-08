import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { Navigate } from "react-router-dom";
import { Scan, Eye, EyeOff, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function LoginPage() {
  const { login, signup, session, loading } = useAuth();
  const { t } = useI18n();
  const [isSignup, setIsSignup] = useState(false);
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
      if (res.error) setError(res.error);
      else setInfo(t("auth.checkEmail"));
    } else {
      const res = await login(email, password);
      if (res.error) setError(res.error);
    }
    setBusy(false);
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-8">
        <div className="text-center space-y-2">
          <Scan className="w-10 h-10 text-primary mx-auto" />
          <h1 className="text-3xl font-display tracking-widest text-foreground uppercase">Ayonix</h1>
          <p className="text-xs text-muted-foreground tracking-wide">
            {isSignup ? t("auth.createAccount") : t("auth.login")}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {isSignup && (
            <>
              <div className="space-y-2">
                <Label htmlFor="company" className="text-xs text-muted-foreground tracking-wide">
                  {t("auth.companyName")} <span className="text-destructive">*</span>
                </Label>
                <div className="relative">
                  <Building2 className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input id="company" value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme Corporation" required className="bg-card border-border ps-10" />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="name" className="text-xs text-muted-foreground tracking-wide">{t("auth.fullName")}</Label>
                <Input id="name" value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Alexandra Noir" required className="bg-card border-border" />
              </div>
            </>
          )}
          <div className="space-y-2">
            <Label htmlFor="email" className="text-xs text-muted-foreground tracking-wide">{t("auth.email")}</Label>
            <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@ayonix.com" required className="bg-card border-border" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password" className="text-xs text-muted-foreground tracking-wide">{t("auth.password")}</Label>
            <div className="relative">
              <Input id="password" type={showPw ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required minLength={6} className="bg-card border-border pe-10" />
              <button type="button" onClick={() => setShowPw(!showPw)} className="absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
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

        <p className="text-center text-xs text-muted-foreground">
          {isSignup ? t("auth.alreadyHaveAccount") : t("auth.dontHaveAccount")}{" "}
          <button onClick={() => { setIsSignup(!isSignup); setError(""); setInfo(""); }} className="text-primary hover:underline">
            {isSignup ? t("auth.login") : t("auth.signup")}
          </button>
        </p>
      </div>
    </div>
  );
}
