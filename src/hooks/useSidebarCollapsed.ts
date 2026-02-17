import { useState, useEffect, useCallback } from "react";

const STORAGE_KEY = "ayonix_sidebar_collapsed";
const listeners: Array<(v: boolean) => void> = [];

function getStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function setStored(v: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, String(v));
  } catch {}
  listeners.forEach((fn) => fn(v));
}

export const SIDEBAR_WIDTH_EXPANDED = 240;
export const SIDEBAR_WIDTH_COLLAPSED = 64;

export function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(getStored);

  useEffect(() => {
    const handler = (v: boolean) => setCollapsed(v);
    listeners.push(handler);
    return () => {
      const idx = listeners.indexOf(handler);
      if (idx >= 0) listeners.splice(idx, 1);
    };
  }, []);

  const toggle = useCallback(() => {
    const next = !collapsed;
    setStored(next);
    setCollapsed(next);
  }, [collapsed]);

  return {
    collapsed,
    toggle,
    width: collapsed ? SIDEBAR_WIDTH_COLLAPSED : SIDEBAR_WIDTH_EXPANDED,
  };
}
