import { Suspense, lazy, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n } from "@/contexts/I18nContext";
import { LoginLayout } from "@/components/login/LoginLayout";
import { Heading, Message, PasswordField, PrimaryButton } from "@/components/login/parts";
import { passedSecondStep } from "@/components/security/session";
import { supabase } from "@/integrations/supabase/client";
import { isServiceUnreachable } from "@/lib/authErrors";

const CodeForm = lazy(() => import("@/components/security/SecondStep").then((m) => ({ default: m.CodeForm })));

/**
 * Where the link in a password reset email lands. The link signs its owner in
 * for this one purpose (the auth service's recovery session); here they choose
 * the new password, and then go on into the console.
 */
export default function ResetPasswordPage() {
  const { session, loading } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const owesCode = !!session?.user?.factors?.some((f) => f.status === "verified") && !passedSecondStep(session);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (password !== confirm) {
      setError(t("login.mismatch"));
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (err) {
      setError(isServiceUnreachable(err) ? t("auth.serviceUnreachable") : err.message);
      return;
    }
    setSaved(true);
    setTimeout(() => navigate("/", { replace: true }), 1200);
  };

  return (
    <LoginLayout>
      <Heading title={t("login.resetTitle")} subtitle={t("login.resetSubtitle")} />
      {loading ? (
        <p className="text-center text-sm">{t("common.loading")}</p>
      ) : !session ? (
        <div className="space-y-6 text-center">
          <Message kind="error">{t("login.resetExpired")}</Message>
          <p className="text-sm">
            <Link to="/login" className="font-medium text-[var(--login-link)] hover:underline">
              {t("login.backToSignIn")}
            </Link>
          </p>
        </div>
      ) : owesCode ? (
        // The sign-in service changes a password only after the second step.
        <Suspense fallback={<p className="text-center text-sm">{t("common.loading")}</p>}><CodeForm onDone={() => undefined} /></Suspense>
      ) : (
        <form onSubmit={save} className="space-y-5">
          <PasswordField id="new-password" name="new-password" autoComplete="new-password" label={t("login.newPassword")}
            placeholder={t("login.newPasswordPlaceholder")} value={password} onChange={setPassword} required minLength={6} />
          <PasswordField id="confirm-password" name="confirm-password" autoComplete="new-password" label={t("login.confirmPassword")}
            placeholder={t("login.newPasswordPlaceholder")} value={confirm} onChange={setConfirm} required minLength={6} />
          {error && <Message kind="error">{error}</Message>}
          {saved && <Message kind="info">{t("login.passwordSaved")}</Message>}
          <div className="pt-2">
            <PrimaryButton disabled={busy || saved}>{busy ? t("login.saving") : t("login.savePassword")}</PrimaryButton>
          </div>
        </form>
      )}
    </LoginLayout>
  );
}
