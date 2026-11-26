import { describe, expect, it } from 'vitest';
import { RevgasError, RevgasHttpClient } from '../src/revgas/client.js';

function fakeFetch(handler: (url: string, init: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; init: RequestInit; at: number }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, at: Date.now() });
    const r = handler(url, init);
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const seq = (list: { status: number; body: unknown }[]) => () => list.shift() ?? { status: 200, body: {} };
const venda = { establishment_id: 1, channel: 'WHATSAPP', origin: 'INTEGRATION', option: 'NORMAL', broadcast: 'NONE', products: [], payments: [] } as const;

describe('cliente HTTP da RevGás', () => {
  it('manda a KEY no Authorization (sem Bearer) e respeita 1 req/s', async () => {
    const { fn, calls } = fakeFetch(() => ({ status: 200, body: { id: 1, logs: [] } }));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'KEY', minIntervalMs: 200, fetchImpl: fn });
    await Promise.all([c.getSale(1), c.getSale(2), c.getSale(3)]);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('KEY');
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(190);
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(190);
  });

  it('descobre o que a KEY libera: vendas sim, clientes não (403)', async () => {
    const { fn } = fakeFetch((url) => (url.includes('/customers') ? { status: 403, body: { message: "User doesn't have access to this resource" } } : { status: 200, body: { data: [] } }));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'K', minIntervalMs: 0, fetchImpl: fn });
    expect(await c.scopes()).toEqual({ vendas: true, clientes: false });
  });

  it('busca cliente pelo telefone no formato do ERP (55 + DDD + número)', async () => {
    const { fn, calls } = fakeFetch(() => ({ status: 200, body: { data: [{ id: 9, name: 'Ana' }], pagination: {} } }));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'K', minIntervalMs: 0, fetchImpl: fn });
    expect((await c.findCustomerByPhone('5586999990001'))?.id).toBe(9);
    expect(calls[0].url).toBe('https://x/v1/customers?phone=5586999990001&page_size=1');
  });

  it('repete GET em 429 e em erro 5xx', async () => {
    const { fn, calls } = fakeFetch(seq([{ status: 429, body: {} }, { status: 503, body: {} }, { status: 200, body: { id: 7, logs: [] } }]));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'K', minIntervalMs: 0, fetchImpl: fn });
    expect((await c.getSale(7)).id).toBe(7);
    expect(calls).toHaveLength(3);
  }, 15_000);

  it('NUNCA repete POST /sales em 5xx (a venda pode ter sido criada)', async () => {
    const { fn, calls } = fakeFetch(() => ({ status: 500, body: { message: 'boom' } }));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'K', minIntervalMs: 0, fetchImpl: fn });
    await expect(c.createSale(venda as never)).rejects.toBeInstanceOf(RevgasError);
    expect(calls).toHaveLength(1);
  });

  it('repete POST /sales em 409 de lock (nada foi gravado)', async () => {
    const { fn, calls } = fakeFetch(seq([{ status: 409, body: { message: 'cannot modify object due to lock, try again' } }, { status: 201, body: { id: 99, logs: [] } }]));
    const c = new RevgasHttpClient({ baseUrl: 'https://x/v1', apiKey: 'K', minIntervalMs: 0, fetchImpl: fn });
    expect((await c.createSale(venda as never)).id).toBe(99);
    expect(calls).toHaveLength(2);
  });
});
