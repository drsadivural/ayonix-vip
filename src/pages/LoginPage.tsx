import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { ArrowRight, Building2, Check, ExternalLink, Mail, User, Users } from "lucide-react";
import { AuthError } from "@supabase/supabase-js";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { LoginLayout } from "@/components/login/LoginLayout";
import { BackToSignIn, Field, Heading, LinkButton, Message, OutlineButton, PasswordField, PrimaryButton } from "@/components/login/parts";
import { supabase } from "@/integrations/supabase/client";
import { invokeFunction } from "@/lib/edgeFunctions";
import { isServiceUnreachable } from "@/lib/authErrors";
import { rememberedChoice, setRememberMe } from "@/lib/rememberMe";

/**
 * The sign-in page, after the design's light and dark mockups: sign in, with
 * "Remember me" (lib/rememberMe), a password reset link and single sign-on.
 * Creating an account and the free test stay reachable from a line under
 * the form. Each is a view of the same panel.
 */
type View = "signin" | "signup" | "trial" | "forgot" | "sso";

// ─── What the server's answers mean, in the reader's words ───────────────

function status(error: unknown): number | undefined {
  return error instanceof AuthError ? error.status : undefined;
}

// ─── The page ─────────────────────────────────────────────────────────────

export default function LoginPage() {
  const { login, signup, session, loading } = useAuth();
  const { t } = useI18n();
  const [view, setView] = useState<View>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [remember, setRemember] = useState(() => rememberedChoice() === true);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  if (!loading && session) {
    return <Navigate to="/" replace />;
  }

  const show = (next: View) => {
    setView(next);
    setError("");
    setInfo("");
  };

  const fail = (err: { message?: string } | string | null | undefined, unreachable: boolean) => {
    setError(unreachable ? t("auth.serviceUnreachable") : (typeof err === "string" ? err : err?.message) || t("errors.serverError"));
  };

  const signIn = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    setRememberMe(remember);
    const res = await login(email, password);
    if (res.error) fail(res.error, !!res.unreachable);
    setBusy(false);
  };

  const createAccount = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    if (!companyName.trim()) {
      setError(t("errors.requiredField"));
      return;
    }
    setBusy(true);
    setRememberMe(remember);
    const res = await signup(email, password, fullName, companyName.trim());
    if (res.error) fail(res.error, !!res.unreachable);
    else setInfo(t("auth.checkEmail"));
    setBusy(false);
  };

  const startTrial = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      const { data, error: fnErr } = await invokeFunction("trial-signup", {
        body: { full_name: fullName, email },
      });
      if (fnErr) {
        fail(fnErr.message || "Failed to start trial", isServiceUnreachable(fnErr));
      } else if (data?.error) {
        setError(data.error);
      } else if (data?.session) {
        setRememberMe(remember);
        await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        // Marks the trial for its clean-up when the user signs out (AuthContext).
        sessionStorage.setItem("ayonix_trial", "true");
        sessionStorage.setItem("ayonix_trial_token", data.session.access_token);
      }
    } catch (err) {
      fail(err as Error, isServiceUnreachable(err));
    }
    setBusy(false);
  };

  const sendResetLink = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (!err) setInfo(t("login.linkSent").replace("{email}", email.trim()));
      else if (isServiceUnreachable(err)) fail(err, true);
      // The auth service answers 500 when it has no way to send mail (no SMTP).
      else if ((status(err) ?? 0) >= 500 || /send|smtp|mail/i.test(err.message)) setError(t("login.noEmail"));
      else fail(err, false);
    } catch (err) {
      fail(err as Error, isServiceUnreachable(err));
    }
    setBusy(false);
  };

  const singleSignOn = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    const domain = email.trim().split("@").pop()?.toLowerCase() ?? "";
    if (!domain) {
      setError(t("errors.requiredField"));
      return;
    }
    setBusy(true);
    try {
      setRememberMe(remember);
      const { data, error: err } = await supabase.auth.signInWithSSO({
        domain,
        options: { redirectTo: `${window.location.origin}/` },
      });
      if (!err && data?.url) {
        window.location.assign(data.url);
        return;
      }
      if (err && isServiceUnreachable(err)) fail(err, true);
      else if (err && (err.code === "sso_provider_not_found" || /no sso provider/i.test(err.message)))
        setError(t("login.ssoNoProvider").replace("{domain}", domain));
      // Off on this server: SAML is disabled, or the endpoint is not there.
      else setError(t("login.ssoOff"));
    } catch (err) {
      fail(err as Error, isServiceUnreachable(err));
    }
    setBusy(false);
  };

  const feedback = (
    <>
      {error && <Message kind="error">{error}</Message>}
      {info && <Message kind="info">{info}</Message>}
    </>
  );

  return (
    <LoginLayout>
      {view === "signin" && (
        <>
          <Heading title={t("login.welcome")} subtitle={t("login.subtitle")} />
          <form onSubmit={signIn} className="space-y-6 [@media(max-height:860px)]:space-y-4">
            <Field id="email" name="email" type="email" autoComplete="email" icon={Mail} label={t("login.email")}
              placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} required />
            <PasswordField id="password" name="password" autoComplete="current-password" label={t("login.password")}
              placeholder={t("login.passwordPlaceholder")} value={password} onChange={setPassword} required />
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
              <label className="flex cursor-pointer select-none items-center gap-3 whitespace-nowrap text-[var(--login-ink)]">
                <span className="relative flex h-5 w-5 shrink-0">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                    className="peer h-5 w-5 cursor-pointer appearance-none rounded border-[1.5px] border-[var(--login-field-line)] bg-[var(--login-field)] transition-colors checked:border-[var(--login-primary)] checked:bg-[var(--login-primary)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--login-focus)]"
                  />
                  <Check className="pointer-events-none absolute inset-0.5 hidden h-4 w-4 text-white peer-checked:block" strokeWidth={3} />
                </span>
                {t("login.remember")}
              </label>
              <span className="whitespace-nowrap">
                <LinkButton onClick={() => show("forgot")}>{t("login.forgot")}</LinkButton>
              </span>
            </div>
            {feedback}
            <div className="space-y-5 pt-2 [@media(max-height:860px)]:space-y-3 [@media(max-height:860px)]:pt-0">
              <PrimaryButton disabled={busy}>
                {busy ? t("login.signingIn") : t("login.signIn")}
                {!busy && <ArrowRight className="h-5 w-5 dark:hidden" strokeWidth={2} />}
              </PrimaryButton>
              <OutlineButton onClick={() => show("sso")} disabled={busy}>
                <Users className="h-6 w-6 text-[var(--login-link)] dark:hidden" strokeWidth={1.75} />
                <ExternalLink className="hidden h-5 w-5 dark:block" strokeWidth={1.75} />
                {t("login.sso")}
              </OutlineButton>
            </div>
          </form>
          <div className="mt-7 flex flex-col items-center gap-1 text-xs text-[var(--login-text)] [@media(max-height:860px)]:mt-4">
            <p>
              {t("login.noAccount")} <LinkButton onClick={() => show("signup")}>{t("login.createOne")}</LinkButton>
            </p>
            <LinkButton onClick={() => show("trial")}>{t("login.freeTest")}</LinkButton>
          </div>
        </>
      )}

      {view === "signup" && (
        <>
          <Heading compact title={t("login.signupTitle")} subtitle={t("login.signupSubtitle")} />
          <form onSubmit={createAccount} className="space-y-5">
            <Field id="company" name="organization" autoComplete="organization" icon={Building2} label={t("login.companyName")}
              placeholder={t("login.companyPlaceholder")} value={companyName} onChange={setCompanyName} required />
            <Field id="name" name="name" autoComplete="name" icon={User} label={t("login.fullName")}
              placeholder={t("login.fullNamePlaceholder")} value={fullName} onChange={setFullName} required />
            <Field id="email" name="email" type="email" autoComplete="email" icon={Mail} label={t("login.email")}
              placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} required />
            <PasswordField id="password" name="password" autoComplete="new-password" label={t("login.password")}
              placeholder={t("login.newPasswordPlaceholder")} value={password} onChange={setPassword} required minLength={6} />
            {feedback}
            <div className="pt-2">
              <PrimaryButton disabled={busy}>{busy ? t("login.creating") : t("login.createAccount")}</PrimaryButton>
            </div>
          </form>
          <p className="mt-6 text-center text-sm text-[var(--login-text)]">
            {t("login.haveAccount")} <LinkButton onClick={() => show("signin")}>{t("login.signIn")}</LinkButton>
          </p>
        </>
      )}

      {view === "trial" && (
        <>
          <Heading compact title={t("login.trialTitle")} subtitle={t("login.trialSubtitle")} />
          <form onSubmit={startTrial} className="space-y-5">
            <Field id="trial-name" name="name" autoComplete="name" icon={User} label={t("login.fullName")}
              placeholder={t("login.fullNamePlaceholder")} value={fullName} onChange={setFullName} required />
            <Field id="trial-email" name="email" type="email" autoComplete="email" icon={Mail} label={t("login.email")}
              placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} required />
            {feedback}
            <div className="pt-2">
              <PrimaryButton disabled={busy}>{busy ? t("login.startingTrial") : t("login.startTrial")}</PrimaryButton>
            </div>
          </form>
          <BackToSignIn onClick={() => show("signin")} />
        </>
      )}

      {view === "forgot" && (
        <>
          <Heading compact title={t("login.forgotTitle")} subtitle={t("login.forgotSubtitle")} />
          <form onSubmit={sendResetLink} className="space-y-5">
            <Field id="reset-email" name="email" type="email" autoComplete="email" icon={Mail} label={t("login.email")}
              placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} required />
            {feedback}
            <div className="pt-2">
              <PrimaryButton disabled={busy}>{busy ? t("login.sending") : t("login.sendLink")}</PrimaryButton>
            </div>
          </form>
          <BackToSignIn onClick={() => show("signin")} />
        </>
      )}

      {view === "sso" && (
        <>
          <Heading compact title={t("login.ssoTitle")} subtitle={t("login.ssoSubtitle")} />
          <form onSubmit={singleSignOn} className="space-y-5">
            <Field id="sso-email" name="email" type="email" autoComplete="email" icon={Mail} label={t("login.workEmail")}
              placeholder={t("login.emailPlaceholder")} value={email} onChange={setEmail} required />
            {feedback}
            <div className="pt-2">
              <PrimaryButton disabled={busy}>{busy ? t("login.redirecting") : t("login.continue")}</PrimaryButton>
            </div>
          </form>
          <BackToSignIn onClick={() => show("signin")} />
        </>
      )}
    </LoginLayout>
  );
}
