/** What stands in for the console while a session owes its second step, and the notice before it is required. */
import { Link } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import { LoginLayout } from "@/components/login/LoginLayout";
import { Heading, LinkButton } from "@/components/login/parts";
import { useAuth } from "@/contexts/AuthContext";
import { CodeForm, EnrolForm } from "./SecondStep";
import { useSecurityText } from "./strings";

// Everything the console read so far was read by a session that is shown
// nothing: start again.
const again = () => window.location.reload();

export default function SecondStepPage({ kind }: { kind: "code" | "enrol" }) {
  const { text } = useSecurityText();
  const { logout } = useAuth();
  return (
    <LoginLayout>
      <Heading compact title={text(kind === "code" ? "code.title" : "need.title")} subtitle={text(kind === "code" ? "code.hint" : "need.hint")} />
      {kind === "code" ? <CodeForm onDone={again} /> : <EnrolForm onDone={again} />}
      <p className="mt-6 text-center text-sm"><LinkButton onClick={() => void logout()}>{text("signOut")}</LinkButton></p>
    </LoginLayout>
  );
}

export function GraceNotice({ from }: { from: string }) {
  const { text, locale } = useSecurityText();
  return (
    <div role="status" data-testid="mfa-grace" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-foreground">
      <span className="inline-flex items-center gap-2"><ShieldAlert className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden />
        {text("grace", { date: new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(from)) })}</span>
      <Link to="/account/security" className="font-semibold text-primary hover:underline">{text("setUp")}</Link>
    </div>
  );
}
