/**
 * Asks for the second step before the console opens. The server is what
 * enforces it (a session that owes its code is shown nothing); this says so
 * instead of showing an empty console.
 */
import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { passedSecondStep } from "./session";

const SecondStepPage = lazy(() => import("./SecondStepPage"));
const GraceNotice = lazy(() => import("./SecondStepPage").then((m) => ({ default: m.GraceNotice })));

type State = { kind: "asking" } | { kind: "open"; from?: string } | { kind: "code" | "enrol" };
interface Mine { ok: boolean; enrolled: boolean; required_from: string | null }

export function MfaGate({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const { session } = useAuth();
  const user = session?.user?.id ?? null;
  const passed = passedSecondStep(session);
  // Known without asking: the session itself lists the authenticators.
  const owes = !passed && !!session?.user?.factors?.some((f) => f.status === "verified");
  const [answer, setAnswer] = useState<{ user: string; state: State } | null>(null);

  useEffect(() => {
    if (!user || passed || owes) return;
    let on = true;
    const settle = (state: State) => { if (on) setAnswer({ user, state }); };
    // An unreachable or older server is no reason to lock anyone out here: it
    // decides for itself what it shows.
    const late = setTimeout(() => settle({ kind: "open" }), 4000);
    void (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data } = (await (supabase as any).rpc("my_mfa")) as { data: Mine | null };
        clearTimeout(late);
        if (!data || data.ok) settle({ kind: "open", from: data && !data.enrolled ? data.required_from ?? undefined : undefined });
        else settle({ kind: data.enrolled ? "code" : "enrol" });
      } catch {
        clearTimeout(late);
        settle({ kind: "open" });
      }
    })();
    return () => { on = false; clearTimeout(late); };
  }, [user, passed, owes]);

  if (!user || passed) return <>{children}</>;
  const state: State = owes ? { kind: "code" } : answer?.user === user ? answer.state : { kind: "asking" };
  if (state.kind === "asking") return <>{fallback}</>;
  if (state.kind !== "open") return <Suspense fallback={fallback}><SecondStepPage kind={state.kind} /></Suspense>;
  return (
    <>
      {state.from && <Suspense fallback={null}><GraceNotice from={state.from} /></Suspense>}
      {children}
    </>
  );
}
