import type { RevgasCustomer, RevgasCustomerCreate, RevgasPage, RevgasSale, RevgasSaleCreate } from './types.js';

export class RevgasError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(message);
  }
}

/** O que a chave (KEY) da RevGás libera. Descoberto na hora, consultando a própria API. */
export interface RevgasScopes {
  vendas: boolean;
  clientes: boolean;
}

export interface RevgasApi {
  scopes(): Promise<RevgasScopes>;
  createSale(body: RevgasSaleCreate): Promise<RevgasSale>;
  getSale(id: number): Promise<RevgasSale>;
  cancelSale(id: number): Promise<RevgasSale | undefined>;
  findCustomerByPhone(phone55: string): Promise<RevgasCustomer | null>;
  createCustomer(body: RevgasCustomerCreate): Promise<RevgasCustomer>;
}

/**
 * Fila serial: no máximo 1 requisição a cada `minIntervalMs`.
 * A RevGás tem limite GLOBAL de 1 req/s e responde 429 acima disso.
 */
export class RateLimitedQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private last = 0;
  constructor(private readonly minIntervalMs: number) {}

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      return task();
    });
    this.tail = next.catch(() => undefined);
    return next;
  }
}

interface Options {
  baseUrl: string;
  apiKey: string;
  minIntervalMs: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

const isLock = (body: unknown) => /lock/i.test(String((body as { message?: string })?.message ?? ''));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RevgasHttpClient implements RevgasApi {
  private readonly queue: RateLimitedQueue;
  private readonly retries: number;
  private readonly fetchImpl: typeof fetch;
  private scopeCache?: { at: number; value: RevgasScopes };

  constructor(private readonly opts: Options) {
    this.queue = new RateLimitedQueue(opts.minIntervalMs);
    this.retries = opts.maxRetries ?? 3;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * @param safeToRetry  GET e PUT podem ser repetidos; POST de venda/cliente só em 429 e 409-lock,
   *                     quando temos certeza de que nada foi gravado (senão criaria duplicado).
   */
  private async request<T>(method: string, path: string, body?: unknown, safeToRetry = true): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.queue.run(() =>
        this.fetchImpl(`${this.opts.baseUrl}${path}`, {
          method,
          headers: { Authorization: this.opts.apiKey, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        }),
      );
      const text = await res.text();
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = text;
      }
      if (res.ok) return json as T;

      const nothingWritten = res.status === 429 || (res.status === 409 && isLock(json));
      const transient = nothingWritten || res.status >= 500;
      if (attempt < this.retries && (nothingWritten || (safeToRetry && transient))) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      const msg = (json as { message?: string })?.message ?? `HTTP ${res.status}`;
      throw new RevgasError(`RevGás ${method} ${path}: ${msg}`, res.status, json);
    }
  }

  async scopes(): Promise<RevgasScopes> {
    if (this.scopeCache && Date.now() - this.scopeCache.at < 10 * 60_000) return this.scopeCache.value;
    const probe = async (path: string) => {
      try {
        await this.request('GET', path);
        return true;
      } catch (err) {
        if (err instanceof RevgasError && (err.status === 403 || err.status === 401)) return false;
        throw err;
      }
    };
    const value = { vendas: await probe('/sales?page_size=1'), clientes: await probe('/customers?page_size=1') };
    this.scopeCache = { at: Date.now(), value };
    return value;
  }

  createSale(body: RevgasSaleCreate) {
    return this.request<RevgasSale>('POST', '/sales', body, false);
  }
  getSale(id: number) {
    return this.request<RevgasSale>('GET', `/sales/${id}`);
  }
  cancelSale(id: number) {
    return this.request<RevgasSale | undefined>('PUT', `/sales/${id}/cancel`, { motive_cancel_sale_id: null });
  }
  async findCustomerByPhone(phone55: string) {
    const r = await this.request<RevgasPage<RevgasCustomer>>('GET', `/customers?phone=${encodeURIComponent(phone55)}&page_size=1`);
    return r.data[0] ?? null;
  }
  createCustomer(body: RevgasCustomerCreate) {
    return this.request<RevgasCustomer>('POST', '/customers', body, false);
  }
}
