/**
 * Reading a file of people (CSV) into the rows the server checks and imports
 * (persons_import, 20270107100000_enrolment_watchlists.sql).
 *
 * The first row names the columns. Known names (in any letter case, with
 * spaces or underscores) fill a person's own fields; a column named after one
 * of the company's own fields fills that; any other column is reported and
 * left out. Several categories or lists in one cell are separated by ";".
 */

export interface ImportField { key: string; label: string }

export interface ImportRow {
  display_name: string;
  surname?: string;
  external_id?: string;
  email?: string;
  phone?: string;
  notes?: string;
  tags?: string[];
  valid_until?: string;
  lists?: string[];
  fields?: Record<string, string>;
}

export interface ParsedImport {
  rows: ImportRow[];
  /** Columns of the file that were not understood. */
  unknown: string[];
  /** Columns of the file, by what they fill. */
  columns: string[];
  /** Why the file could not be read at all. */
  problem: "empty" | "no_name" | "too_many" | null;
}

export const IMPORT_MAX_ROWS = 2000;

const KNOWN: Record<string, keyof ImportRow> = {
  name: "display_name", display_name: "display_name", first_name: "display_name", given_name: "display_name",
  surname: "surname", last_name: "surname", family_name: "surname",
  id: "external_id", external_id: "external_id", employee_id: "external_id", person_id: "external_id",
  email: "email", e_mail: "email",
  phone: "phone", telephone: "phone", mobile: "phone",
  notes: "notes", note: "notes",
  category: "tags", categories: "tags", tags: "tags", tag: "tags",
  valid_until: "valid_until", expires: "valid_until", expiry: "valid_until", end_date: "valid_until",
  lists: "lists", list: "lists", watchlist: "lists", watchlists: "lists",
};

const slug = (s: string) => s.trim().toLowerCase().replace(/^\uFEFF/, "").replace(/[\s\-.]+/g, "_").replace(/[^a-z0-9_]/g, "");

/**
 * The cells of a CSV text: commas or semicolons or tabs between cells
 * (whichever the first line uses most), quotes around a cell that holds one,
 * a doubled quote for a quote. Blank lines are left out.
 */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, "");
  const first = body.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string) => first.split(ch).length - 1;
  const sep = [",", ";", "\t"].sort((a, b) => count(b) - count(a))[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") {
      quoted = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const many = (cell: string) => cell.split(/[;|]/).map((s) => s.trim()).filter(Boolean);

/** The rows of a file of people, for the company's own `fields`. */
export function readImport(text: string, fields: ImportField[] = []): ParsedImport {
  const cells = parseCsv(text);
  if (cells.length < 2) return { rows: [], unknown: [], columns: [], problem: "empty" };
  const own = new Map<string, string>();
  for (const f of fields) {
    own.set(slug(f.key), f.key);
    own.set(slug(f.label), f.key);
  }
  const header = cells[0].map((h) => {
    const s = slug(h);
    if (KNOWN[s]) return { kind: "known" as const, to: KNOWN[s] };
    if (own.has(s)) return { kind: "field" as const, to: own.get(s)! };
    return { kind: "unknown" as const, to: h.trim() };
  });
  const unknown = header.filter((h) => h.kind === "unknown" && h.to !== "").map((h) => h.to);
  const columns = header.filter((h) => h.kind !== "unknown").map((h) => h.to);
  if (!header.some((h) => h.kind === "known" && h.to === "display_name")) return { rows: [], unknown, columns, problem: "no_name" };
  if (cells.length - 1 > IMPORT_MAX_ROWS) return { rows: [], unknown, columns, problem: "too_many" };

  const rows = cells.slice(1).map((line) => {
    const row: ImportRow = { display_name: "" };
    header.forEach((h, i) => {
      const value = (line[i] ?? "").trim();
      if (h.kind === "field") {
        (row.fields ??= {})[h.to] = value;
      } else if (h.kind === "known") {
        if (h.to === "tags" || h.to === "lists") row[h.to] = [...(row[h.to] ?? []), ...many(value)];
        else if (h.to !== "fields") row[h.to] = value;
      }
    });
    return row;
  });
  return { rows, unknown, columns, problem: null };
}

const quote = (s: string) => (/[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** A file to start from: the columns, and one example row. */
export function importTemplate(fields: ImportField[] = []): string {
  const head = ["name", "surname", "id", "email", "phone", "category", "valid_until", "lists", "notes", ...fields.map((f) => f.key)];
  const example = ["Ada", "Lovelace", "E-1001", "ada@example.com", "", "Employee", "2030-12-31", "", "", ...fields.map(() => "")];
  return [head, example].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";
}

/** The rows the server refused, as a file to correct and import again. */
export function errorsCsv(results: { row: number; name: string; external_id: string | null; errors: string[] }[]): string {
  const lines = [["row", "name", "id", "problems"], ...results.filter((r) => r.errors.length).map((r) => [String(r.row + 1), r.name, r.external_id ?? "", r.errors.join(" ")])];
  return lines.map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";
}
