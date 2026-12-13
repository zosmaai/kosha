import type { Db } from "../src/db";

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

/** Echoing fetch: answers every requested question id with `handler`'s payload. */
export function echoingFetch(handler: (question: { id: string; type: string }) => Record<string, unknown>) {
  const requests: { url: string; body: unknown }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = (init?.body ? JSON.parse(String(init.body)) : { questions: {} }) as {
      questions?: Record<string, { type: string }>;
    };
    requests.push({ url: String(url), body });
    const answers: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(body.questions ?? {})) {
      answers[id] = handler({ id, ...question });
    }
    return new Response(JSON.stringify({ model: "test-model", answers, usage: {}, latency_ms: 1 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, requests };
}

/** Fetch stub that only resolves after `delayMs`, rejecting early on AbortSignal. */
export function abortableFetch(delayMs: number) {
  const requests: { url: string; signal?: AbortSignal }[] = [];
  const impl = ((url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      requests.push({ url: String(url), signal: signal ?? undefined });
      const timer = setTimeout(() => resolve(new Response("{}")), delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new Error("aborted"));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    })) as unknown as typeof fetch;
  return { impl, requests };
}
