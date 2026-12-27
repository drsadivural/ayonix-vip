/**
 * Text for enrolment records, review, import, settings and named watchlists,
 * in the console's five languages. Kept with the pages (loaded on demand),
 * not in src/locales, which every visitor downloads before the sign-in form
 * appears (scripts/bundle-budget.mjs).
 */
import { useCallback } from "react";
import { useI18n, type Locale } from "@/contexts/I18nContext";
import { en, type PeopleDictionary, type PeopleKey } from "./strings.en";
import { ja } from "./strings.ja";
import { ar } from "./strings.ar";
import { es } from "./strings.es";
import { ru } from "./strings.ru";

export const PEOPLE_DICTIONARIES: Record<Locale, PeopleDictionary> = { en, ja, ar, es, ru };
export const PEOPLE_KEYS = Object.keys(en) as PeopleKey[];
export type { PeopleKey };
export type PeopleText = (key: PeopleKey, vars?: Record<string, string | number>) => string;

export function fill(text: string, vars?: Record<string, string | number>): string {
  return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text;
}

export function usePeopleText(): PeopleText {
  const { locale } = useI18n();
  return useCallback((key, vars) => fill((PEOPLE_DICTIONARIES[locale] ?? en)[key] ?? en[key], vars), [locale]);
}
