import type { Db, QueryResult, SqlClient, Stmt } from './types';

/**
 * Postgres behind D1's interface. SQL keeps D1's numbered placeholders (?1, ?2, …), rewritten to $1, $2, …;
 * a batch runs in one transaction, like D1's. The client must return int8 as numbers and json/jsonb as text
 * (see TYPE_PARSERS), as D1 did.
 */
export class PgDb implements Db {
  constructor(private readonly client: SqlClient) {}

  prepare(sql: string): Stmt {
    return new PgStmt(this.client, toDollarParams(sql), []);
  }

  async batch<T = unknown>(statements: readonly Stmt[]): Promise<QueryResult<T>[]> {
    if (statements.length === 0) return [];
    return this.client.transaction(async (tx) => {
      const results: QueryResult<T>[] = [];
      for (const s of statements) results.push(await asPg(s).runOn<T>(tx));
      return results;
    });
  }
}

class PgStmt implements Stmt {
  constructor(
    private readonly client: SqlClient,
    readonly sql: string,
    readonly values: readonly unknown[],
  ) {}

  bind(...values: unknown[]): Stmt {
    return new PgStmt(this.client, this.sql, values.map((v) => (v === undefined ? null : v)));
  }

  async runOn<T>(client: SqlClient): Promise<QueryResult<T>> {
    const { rows, rowCount } = await client.query(this.sql, this.values);
    return { results: rows as T[], meta: { changes: rowCount } };
  }

  all<T>(): Promise<QueryResult<T>> {
    return this.runOn<T>(this.client);
  }

  async first<T>(): Promise<T | null> {
    const { results } = await this.runOn<T>(this.client);
    return results[0] ?? null;
  }

  run(): Promise<QueryResult> {
    return this.runOn(this.client);
  }
}

function asPg(s: Stmt): PgStmt {
  if (!(s instanceof PgStmt)) throw new Error('batch takes statements from the same database');
  return s;
}

/** ?1 → $1, outside quoted strings and identifiers. */
export function toDollarParams(sql: string): string {
  return sql.replace(/('(?:[^']|'')*'|"(?:[^"]|"")*")|\?(\d+)/g, (match, quoted: string | undefined, n: string | undefined) =>
    quoted !== undefined ? match : `$${n}`,
  );
}

/** Postgres type OIDs whose text form the app wants as-is or as a JS number. */
export const PG_TYPES = { INT8: 20, JSON: 114, JSONB: 3802 } as const;

/** int8 (bigint, COUNT) as a number, json/jsonb as their text, as D1 returned them. */
export const TYPE_PARSERS: Record<number, (value: string) => unknown> = {
  [PG_TYPES.INT8]: (v) => Number(v),
  [PG_TYPES.JSON]: (v) => v,
  [PG_TYPES.JSONB]: (v) => v,
};
