import type { Db } from "../src/db.js";

/**
 * Records every query and answers from `handler`.
 * `handler` receives the SQL and params and returns the rows for that query.
 */
export class FakeDb implements Db {
  readonly calls: { sql: string; params?: unknown[] }[] = [];
  constructor(
    private handler: (sql: string, params?: unknown[]) => unknown[] = () => [],
  ) {}

  async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    this.calls.push({ sql, params });
    return (await this.handler(sql, params)) as T[];
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async close(): Promise<void> {}
}

/** A fetch stub returning a JSON body, recording each request. */
export function fakeFetch(body: unknown, status = 200) {
  const requests: { url: string; body: unknown }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, requests };
}
