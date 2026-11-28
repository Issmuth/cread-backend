/**
 * The query-plan check (Requirement 32.3, task 2.4): every statement the services ran in a contract run is
 * explained with sequential scans priced out (`enable_seqscan = off`), so a plan that still scans a table
 * whole has no index to serve it, at any table size (decision I63). Statements on the catalogue's small
 * fixed tables, which the server reads whole by design, are let through.
 */
import type { PGlite } from '@electric-sql/pglite';

import type { RanStatement } from '../support/db';

/** Tables of a few dozen rows that the Ingest_Tool writes and the services read whole. */
export const WHOLE_READ_TABLES = new Set(['drawers', 'featured', 'first_books', 'seal_defs', 'venues', 'hunts']);

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Plans?: PlanNode[];
}

function seqScans(node: PlanNode, out: string[]): void {
  if (node['Node Type'] === 'Seq Scan' && node['Relation Name'] !== undefined) out.push(node['Relation Name']);
  for (const child of node.Plans ?? []) seqScans(child, out);
}

/** Each distinct statement that scans a table whole, with the tables it scans. */
export async function sequentialScans(client: PGlite, ran: readonly RanStatement[]): Promise<{ sql: string; tables: string[] }[]> {
  const distinct = new Map<string, RanStatement>();
  for (const s of ran) if (/^\s*(select|update|delete|with)\b/i.test(s.sql) && !distinct.has(s.sql)) distinct.set(s.sql, s);
  const found: { sql: string; tables: string[] }[] = [];
  await client.exec('set enable_seqscan = off');
  try {
    for (const s of distinct.values()) {
      const { rows } = await client.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(`explain (format json) ${s.sql}`, s.params);
      const tables: string[] = [];
      const plan = rows[0]?.['QUERY PLAN'][0]?.Plan;
      if (plan !== undefined) seqScans(plan, tables);
      const bad = tables.filter((t) => !WHOLE_READ_TABLES.has(t));
      if (bad.length > 0) found.push({ sql: s.sql, tables: [...new Set(bad)] });
    }
  } finally {
    await client.exec('reset enable_seqscan');
  }
  return found;
}
