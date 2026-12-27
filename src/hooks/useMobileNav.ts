import { useCallback, useEffect, useState } from "react";

/**
 * Whether the side menu is open on a small screen, where it is a drawer over
 * the page instead of a column beside it. Shared by the menu and the button
 * that opens it (the top bar).
 */
let open = false;
const listeners = new Set<(v: boolean) => void>();
const set = (v: boolean) => {
  open = v;
  listeners.forEach((fn) => fn(v));
};

export function useMobileNav() {
  const [isOpen, setIsOpen] = useState(open);
  useEffect(() => {
    listeners.add(setIsOpen);
    return () => { listeners.delete(setIsOpen); };
  }, []);
  return {
    open: isOpen,
    show: useCallback(() => set(true), []),
    hide: useCallback(() => set(false), []),
  };
}
