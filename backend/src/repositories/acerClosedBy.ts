/**
 * Who closed an Acer call. brand_calls keeps only which login it was ("USER:<id>",
 * "SPECIAL_ACCESS:<id>" or "VENDOR_ACCESS:<id>"); the pages show its name instead.
 *
 * Both pieces of SQL are for a query that reads brand_calls as b.
 */
export const CLOSED_BY_NAME =
  "COALESCE(NULLIF(TRIM(u.username), ''), u.email, s.username, v.username)";

export const JOIN_CLOSED_BY = `LEFT JOIN users u ON b.closed_by = 'USER:' || u.id::text
        LEFT JOIN special_access s ON b.closed_by = 'SPECIAL_ACCESS:' || s.id::text
        LEFT JOIN vendor_access v ON b.closed_by = 'VENDOR_ACCESS:' || v.id::text`;

/** Empty when no login is noted down, as on an open call. */
export function closedByText(row: {
  closed_by: string | null;
  closed_by_name: string | null;
}): string {
  return row.closed_by_name?.trim() || (row.closed_by ? "Deleted login" : "");
}
