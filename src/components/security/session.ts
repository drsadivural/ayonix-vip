/** In a file of its own: the first page needs only this. */
import type { Session } from "@supabase/supabase-js";

/** Whether this session passed the second step, as its token says. */
export function passedSecondStep(session: Session | null): boolean {
  try {
    const part = session!.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part)).aal === "aal2";
  } catch {
    return false;
  }
}
