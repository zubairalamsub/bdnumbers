import pg from 'pg';
import { TYPE_PARSERS } from './pg';
import type { SqlClient } from './types';

export function createPool(connectionString: string, max = 10): pg.Pool {
  return new pg.Pool({
    connectionString,
    max,
    types: {
      getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
        TYPE_PARSERS[oid] ?? pg.types.getTypeParser(oid, format)) as pg.CustomTypesConfig['getTypeParser'],
    },
  });
}

type Queryable = pg.Pool | pg.PoolClient;

function clientOf(q: Queryable, inTransaction: boolean): SqlClient {
  return {
    async query(text, params) {
      const res = await q.query(text, params as unknown[]);
      return { rows: res.rows as Record<string, unknown>[], rowCount: res.rowCount ?? 0 };
    },
    async exec(sql) {
      // No values: the simple protocol, which runs a script of several statements.
      await q.query(sql);
    },
    async transaction(fn) {
      if (inTransaction) return fn(this);
      const client = await (q as pg.Pool).connect();
      try {
        await client.query('BEGIN');
        const result = await fn(clientOf(client, true));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/** A pool as the SqlClient PgDb runs on. */
export function poolClient(pool: pg.Pool): SqlClient {
  return clientOf(pool, false);
}
