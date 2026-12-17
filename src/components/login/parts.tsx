import { useState, type ReactNode } from "react";
import { Eye, EyeOff, Lock, type LucideIcon } from "lucide-react";
import { useI18n } from "@/contexts/I18nContext";
import { cn } from "@/lib/utils";

/*
 * The sign-in page's form pieces, styled after the design: a centred heading,
 * labelled fields with an icon, a solid and an outlined button, link buttons
 * and messages. Colours come from the page's variables (index.css,
 * .login-page), so each piece follows the theme.
 */

/** The panel's heading: large for "Welcome back", a size down for the others. */
export function Heading({ title, subtitle, compact }: { title: string; subtitle: string; compact?: boolean }) {
  return (
    <div className="mb-9 text-center [@media(max-height:860px)]:mb-6">
      <h1
        className={cn(
          "font-bold tracking-tight text-[var(--login-ink)]",
          compact ? "text-3xl" : "text-4xl [@media(max-height:860px)]:text-3xl",
        )}
      >
        {title}
      </h1>
      <p className="mt-3 text-base text-[var(--login-text)] [text-wrap:balance] [word-break:auto-phrase] [@media(max-height:860px)]:mt-2">{subtitle}</p>
    </div>
  );
}

interface FieldProps {
  id: string;
  label: string;
  icon: LucideIcon;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  name?: string;
  autoComplete?: string;
  placeholder?: string;
  required?: boolean;
  minLength?: number;
  trailing?: ReactNode;
}

export function Field({ id, label, icon: Icon, value, onChange, type = "text", trailing, ...input }: FieldProps) {
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-semibold text-[var(--login-ink)]">
        {label}
      </label>
      <div className="relative">
        <Icon className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--login-field-icon)]" strokeWidth={1.6} />
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            "h-12 w-full rounded-lg border border-[var(--login-field-line)] bg-[var(--login-field)] pl-12 text-sm text-[var(--login-ink)] outline-none transition-[border-color,box-shadow]",
            "placeholder:text-[var(--login-field-icon)] focus:border-[var(--login-primary)] focus:ring-4 focus:ring-[var(--login-focus)]",
            trailing ? "pr-12" : "pr-4",
          )}
          {...input}
        />
        {trailing && <div className="absolute right-3 top-1/2 -translate-y-1/2">{trailing}</div>}
      </div>
    </div>
  );
}

export function PasswordField(props: Omit<FieldProps, "type" | "icon" | "trailing">) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      type={shown ? "text" : "password"}
      icon={Lock}
      trailing={
        <button
          type="button"
          onClick={() => setShown(!shown)}
          aria-label={shown ? t("login.hidePassword") : t("login.showPassword")}
          className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--login-ink)] hover:text-[var(--login-link)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--login-focus)]"
        >
          {shown ? <EyeOff className="h-5 w-5" strokeWidth={1.6} /> : <Eye className="h-5 w-5" strokeWidth={1.6} />}
        </button>
      }
    />
  );
}

export function PrimaryButton({ children, disabled }: { children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={disabled}
      className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-lg bg-[var(--login-primary)] text-base font-semibold text-white shadow-[0_6px_16px_-6px_rgba(10,109,221,0.55)] transition-colors hover:bg-[var(--login-primary-hover)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--login-focus)] disabled:cursor-not-allowed disabled:opacity-70"
    >
      {children}
    </button>
  );
}

export function OutlineButton({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-[52px] w-full items-center justify-center gap-3 rounded-lg border border-[var(--login-outline)] bg-transparent text-base font-semibold text-[var(--login-ink)] transition-colors hover:bg-[var(--login-focus)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--login-focus)] disabled:opacity-70"
    >
      {children}
    </button>
  );
}

export function LinkButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="font-medium text-[var(--login-link)] hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {children}
    </button>
  );
}

export function Message({ kind, children }: { kind: "error" | "info"; children: ReactNode }) {
  return (
    <p
      role={kind === "error" ? "alert" : "status"}
      className={cn("text-sm leading-relaxed", kind === "error" ? "text-[var(--login-danger)]" : "text-[var(--login-ok)]")}
    >
      {children}
    </p>
  );
}

export function BackToSignIn({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <p className="mt-6 text-center text-sm">
      <LinkButton onClick={onClick}>{t("login.backToSignIn")}</LinkButton>
    </p>
  );
}
