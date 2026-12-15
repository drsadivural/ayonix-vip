import { supabase } from "@/integrations/supabase/client";

type InvokeOptions = Parameters<typeof supabase.functions.invoke>[1];
/** The parts of a fetch Response this reads. */
type Answer = { json: () => Promise<unknown>; clone?: () => Answer };

/**
 * What an Edge Function said when it answered with an error, if it said
 * anything: our functions answer `{ "error": "<what went wrong>" }`, the edge
 * runtime `{ "message": ... }`, the sign-in service `{ "msg": ... }`.
 *
 * supabase-js reports every non-2xx answer as "Edge Function returned a non-2xx
 * status code" and keeps the answer itself on the error's `context`.
 */
export async function edgeFunctionMessage(error: unknown): Promise<string | null> {
  const context = (error as { context?: Partial<Answer> } | null)?.context;
  if (!context || typeof context.json !== "function") return null;
  const answer = context as Answer;
  try {
    // A copy, so whoever reads the answer next still can.
    const body = (await (typeof answer.clone === "function" ? answer.clone() : answer).json()) as Record<string, unknown> | null;
    for (const key of ["error", "message", "msg", "error_description"]) {
      const said = body?.[key];
      if (typeof said === "string" && said.trim()) return said.trim();
      if (said && typeof said === "object" && typeof (said as { message?: unknown }).message === "string") {
        return (said as { message: string }).message;
      }
    }
  } catch {
    // Not JSON (an HTML error page from a proxy, say): nothing better to say.
  }
  return null;
}

/**
 * `supabase.functions.invoke`, except that an error carries the function's own
 * words. Without this, "This email is already in use" reached the person as
 * "Edge Function returned a non-2xx status code". The error keeps its type, so
 * an answer is still told apart from no answer (isServiceUnreachable).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the same default as supabase-js
export async function invokeFunction<T = any>(name: string, options?: InvokeOptions) {
  const result = await supabase.functions.invoke<T>(name, options);
  if (result?.error) {
    const said = await edgeFunctionMessage(result.error);
    if (said) result.error.message = said;
  }
  return result;
}
