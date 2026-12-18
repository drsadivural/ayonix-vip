import type { SettingsGroup } from "./registry";

/** Text as the search compares it: lower case, accents and other marks dropped ("configuración" finds "configuracion"). */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/**
 * The groups and rows a search finds. Every word must appear in the row's
 * title, subtitle or settings; a group whose own title has them all keeps
 * every row.
 */
export function filterGroups(groups: SettingsGroup[], query: string): SettingsGroup[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  const has = (texts: string[]) => {
    const hay = fold(texts.join("\n"));
    return words.every((w) => hay.includes(w));
  };
  return groups
    .map((g) => (has([g.title]) ? g : { ...g, rows: g.rows.filter((r) => has([r.title, r.subtitle, r.badge ?? "", ...r.keywords])) }))
    .filter((g) => g.rows.length > 0);
}
