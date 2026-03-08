import React, { createContext, useContext, useState, useCallback, useEffect } from "react";
import en from "@/locales/en";
import ja from "@/locales/ja";
import ar from "@/locales/ar";
import es from "@/locales/es";
import ru from "@/locales/ru";

export type Locale = "en" | "ja" | "ar" | "es" | "ru";

interface I18nContextValue {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string) => string;
  dir: "ltr" | "rtl";
}

const I18nContext = createContext<I18nContextValue | null>(null);

const translations: Record<Locale, Record<string, string>> = { en, ja, ar, es, ru };

const RTL_LOCALES: Locale[] = ["ar"];

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const saved = localStorage.getItem("sentinel_locale") as Locale | null;
    if (saved && translations[saved]) return saved;
    return "en";
  });

  const dir = RTL_LOCALES.includes(locale) ? "rtl" : "ltr";

  // Apply dir + lang to <html>
  useEffect(() => {
    document.documentElement.setAttribute("dir", dir);
    document.documentElement.setAttribute("lang", locale);
  }, [locale, dir]);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    localStorage.setItem("sentinel_locale", l);
  }, []);

  const t = useCallback(
    (key: string): string => {
      return translations[locale]?.[key] || translations.en[key] || key;
    },
    [locale]
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, t, dir }}>
      {children}
    </I18nContext.Provider>
  );
}

export const useI18n = () => {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be inside I18nProvider");
  return ctx;
};
