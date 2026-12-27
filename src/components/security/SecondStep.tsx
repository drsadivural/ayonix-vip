/** The second step itself: the code after the password, and adding the authenticator that makes it. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { authenticators, checkCode, message, startAuthenticator, type Authenticator, type NewAuthenticator } from "./data";
import { useSecurityText } from "./strings";

const field = "h-12 w-full rounded-lg border border-border bg-background px-4 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const primary = "flex h-11 w-full items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60";

function CodeField({ value, onChange, disabled, autoFocus }: { value: string; onChange: (v: string) => void; disabled?: boolean; autoFocus?: boolean }) {
  const { text } = useSecurityText();
  return (
    <label className="block text-sm font-medium text-foreground">
      {text("code.label")}
      <input
        // The phone's keyboard shows digits, and offers the code by itself where it can.
        inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={7} required dir="ltr"
        autoFocus={autoFocus} disabled={disabled} value={value}
        // Apps show the code as "123 456": the space is not part of it.
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        className={`${field} mt-1.5 text-center font-mono text-xl tracking-widest`}
      />
    </label>
  );
}

/** Asks for the code of an authenticator already set up. */
export function CodeForm({ onDone }: { onDone: () => void }) {
  const { text } = useSecurityText();
  const [list, setList] = useState<Authenticator[]>([]);
  const [factor, setFactor] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let on = true;
    authenticators().then((a) => { if (on) { setList(a); setFactor(a[0]?.id ?? ""); } }, (e) => on && setError(text("loadError", { error: message(e) })));
    return () => { on = false; };
  }, [text]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (await checkCode(factor, code)) return onDone();
      setError(text("code.wrong"));
      setCode("");
    } catch (err) {
      setError(text("loadError", { error: message(err) }));
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="code-form">
      {list.length > 1 && (
        <label className="block text-sm font-medium text-foreground">
          {text("code.which")}
          <select value={factor} onChange={(e) => setFactor(e.target.value)} className={`${field} mt-1.5 text-sm`}>
            {list.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      )}
      <CodeField value={code} onChange={setCode} autoFocus />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <button type="submit" disabled={busy || !factor || code.length !== 6} className={primary}>{text(busy ? "code.checking" : "code.check")}</button>
      <p className="text-xs text-muted-foreground">{text("code.lost")}</p>
    </form>
  );
}

/** Adds an authenticator: scan, then prove it works. Nothing is on until the code was right. */
export function EnrolForm({ onDone }: { onDone: () => void }) {
  const { text } = useSecurityText();
  const [made, setMade] = useState<NewAuthenticator | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState(text("enrol.nameDefault"));
  const started = useRef(false);

  const start = async () => {
    if (started.current) return;
    started.current = true;
    setError("");
    try {
      setMade(await startAuthenticator(name.trim() || text("enrol.nameDefault")));
    } catch (err) {
      setError(text("failed", { error: message(err) }));
      started.current = false;
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!made) return start();
    setBusy(true);
    setError("");
    try {
      if (await checkCode(made.id, code)) return onDone();
      setError(text("code.wrong"));
      setCode("");
    } catch (err) {
      setError(text("failed", { error: message(err) }));
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="enrol-form">
      {!made ? (
        <>
          <label className="block text-sm font-medium text-foreground">
            {text("enrol.name")}
            <input value={name} maxLength={40} required onChange={(e) => setName(e.target.value)} className={`${field} mt-1.5 text-sm`} />
          </label>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <button type="submit" className={primary}>{text("code.check")}</button>
        </>
      ) : (
        <>
          <p className="text-sm text-foreground">{text("enrol.scan")}</p>
          {/* White in the dark theme too: a phone cannot read it otherwise. */}
          <img src={made.qr} alt={text("enrol.qr")} width={192} height={192} className="mx-auto h-48 w-48 rounded-lg bg-white p-2" />
          <p className="text-sm text-muted-foreground">
            {text("enrol.key")}
            <code dir="ltr" data-testid="enrol-secret" className="mt-1 block select-all break-all rounded bg-muted px-3 py-2 font-mono text-sm text-foreground">{made.secret}</code>
          </p>
          <p className="text-sm text-foreground">{text("enrol.then")}</p>
          <CodeField value={code} onChange={setCode} />
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <button type="submit" disabled={busy || code.length !== 6} className={primary}>{text(busy ? "code.checking" : "enrol.save")}</button>
        </>
      )}
    </form>
  );
}
