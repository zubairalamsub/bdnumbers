// The small slice of D1's and KV's interfaces this app uses, implemented on Postgres (storage/pg.ts,
// storage/kv.ts). Keeping the D1 shape (prepare → bind → all/first/run, batch) kept the query code as it was.

export interface RunMeta {
  /** Rows inserted, updated or deleted. */
  changes: number;
}

export interface QueryResult<T = Record<string, unknown>> {
  results: T[];
  meta: RunMeta;
}

export interface Stmt {
  /** A copy of the statement with these values for $1, $2, … (written ?1, ?2, … in the SQL). */
  bind(...values: unknown[]): Stmt;
  all<T = Record<string, unknown>>(): Promise<QueryResult<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<QueryResult>;
}

export interface Db {
  prepare(sql: string): Stmt;
  /** Run statements in order in one transaction; all or nothing. */
  batch<T = unknown>(statements: readonly Stmt[]): Promise<QueryResult<T>[]>;
}

export interface KvPutOptions {
  /** Seconds until the value expires. */
  expirationTtl?: number;
}

export interface Kv {
  get(key: string): Promise<string | null>;
  get<T>(key: string, type: 'json'): Promise<T | null>;
  put(key: string, value: string, options?: KvPutOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<{ keys: Array<{ name: string }> }>;
}

/** Runs SQL with $n parameters. Implemented by a node-postgres pool and, in tests, by PGlite. */
export interface SqlClient {
  query(text: string, params: readonly unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
  /** Run a script of one or more statements without parameters (migrations). */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (client: SqlClient) => Promise<T>): Promise<T>;
}
