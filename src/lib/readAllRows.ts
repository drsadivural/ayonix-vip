/**
 * Every row a query matches. The server returns at most a set number of rows
 * a request (1000 on the self-hosted servers: PGRST_DB_MAX_ROWS), and cuts
 * the rest off without saying so; the rows are read in pages until all that
 * were counted have come.
 */
export interface RowsPage<T> {
  data: T[] | null;
  error: { message: string } | null;
  count?: number | null;
}

/**
 * `page(from, to)` reads rows from..to (inclusive), in a fixed order, with
 * the count of all matching rows (select(..., { count: "exact" })).
 */
export async function readAllRows<T>(page: (from: number, to: number) => PromiseLike<RowsPage<T>>, pageSize = 1000): Promise<T[]> {
  const rows: T[] = [];
  let total: number | null = null;
  for (;;) {
    const { data, error, count } = await page(rows.length, rows.length + pageSize - 1);
    if (error) throw error;
    const got = data ?? [];
    if (total === null && typeof count === "number") total = count;
    rows.push(...got);
    if (got.length === 0) break;
    if (total !== null ? rows.length >= total : got.length < pageSize) break;
  }
  return rows;
}
