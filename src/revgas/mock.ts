import { RevgasError, type RevgasApi, type RevgasScopes } from './client.js';
import type { RevgasCustomer, RevgasCustomerCreate, RevgasSale, RevgasSaleCreate, RevgasSaleLog } from './types.js';

/**
 * ERP RevGás simulado, para desenvolver e apresentar sem criar vendas reais
 * (a chave da turma é de PRODUÇÃO).
 *
 * A entrega anda sozinha com o tempo, como na vida real:
 *   criada → entregador recebe (+8 s) → saiu para entrega (+16 s) → entregue (+30 s)
 *
 * O estado fica num "store": em memória (testes, dev) ou no Postgres (deploy serverless,
 * em que cada requisição pode cair numa instância diferente).
 */
const STEPS: { status: string; afterMs: number }[] = [
  { status: 'RECEIVED', afterMs: 8_000 },
  { status: 'WARNING', afterMs: 16_000 },
  { status: 'CONFIRM', afterMs: 30_000 },
];
const DELIVERERS = ['Lucas', 'Felipe', 'Thiago'];

export interface MockSale extends RevgasSale {
  createdMs: number;
  canceled: boolean;
}

export interface MockStore {
  nextSaleId(): Promise<number>;
  nextCustomerId(): Promise<number>;
  getSale(id: number): Promise<MockSale | null>;
  saveSale(s: MockSale): Promise<void>;
  findCustomer(phone55: string): Promise<RevgasCustomer | null>;
  hasCustomer(id: number): Promise<boolean>;
  saveCustomer(c: RevgasCustomer): Promise<void>;
}

export class MemoryMockStore implements MockStore {
  private sales = new Map<number, MockSale>();
  private customers: RevgasCustomer[] = [];
  private sale: number;
  private cust = 7_000_000;
  constructor(primeiraVenda = 900_000_000) {
    this.sale = primeiraVenda;
  }
  async nextSaleId() {
    return this.sale++;
  }
  async nextCustomerId() {
    return this.cust++;
  }
  async getSale(id: number) {
    const s = this.sales.get(id);
    return s ? structuredClone(s) : null;
  }
  async saveSale(s: MockSale) {
    this.sales.set(s.id, structuredClone(s));
  }
  async findCustomer(phone55: string) {
    return this.customers.find((c) => c.phones?.includes(phone55)) ?? null;
  }
  async hasCustomer(id: number) {
    return this.customers.some((c) => c.id === id);
  }
  async saveCustomer(c: RevgasCustomer) {
    this.customers.push(structuredClone(c));
  }
}

export class RevgasMockClient implements RevgasApi {
  private readonly store: MockStore;
  private nextLog = Date.now() % 1_000_000;

  constructor(
    private readonly opts: { semClientes?: boolean; speed?: number; now?: () => number; primeiraVenda?: number; store?: MockStore } = {},
  ) {
    this.store = opts.store ?? new MemoryMockStore(opts.primeiraVenda);
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  async scopes(): Promise<RevgasScopes> {
    return { vendas: true, clientes: !this.opts.semClientes };
  }

  private ensureClientes() {
    if (this.opts.semClientes) {
      throw new RevgasError("User doesn't have access to this resource", 403, { message: "User doesn't have access to this resource" });
    }
  }

  async findCustomerByPhone(phone55: string) {
    this.ensureClientes();
    return this.store.findCustomer(phone55);
  }

  async createCustomer(body: RevgasCustomerCreate) {
    this.ensureClientes();
    const c: RevgasCustomer = { id: await this.store.nextCustomerId(), ...body };
    await this.store.saveCustomer(c);
    return c;
  }

  private log(sale: RevgasSale, status: string, user: string, at: number): RevgasSaleLog {
    const l = { id: this.nextLog++, sale_id: sale.id, status, user_name: user, created_at: new Date(at).toISOString() };
    sale.logs.push(l);
    return l;
  }

  async createSale(body: RevgasSaleCreate) {
    if (!body.products?.length) throw new RevgasError('Request error', 422, { message: 'Request error' });
    if (body.customer_id && !(await this.store.hasCustomer(body.customer_id))) {
      throw new RevgasError('customer not found', 422, { message: 'customer not found' });
    }
    const id = await this.store.nextSaleId();
    const now = this.now();
    const total = Math.round(body.products.reduce((s, p) => s + p.quantity * p.value, 0) * 100) / 100;
    const sale: MockSale = {
      id,
      status: 'ACTIVE',
      total,
      observation: body.observation,
      customer_id: body.customer_id ?? null,
      logs: [],
      created_at: new Date(now).toISOString(),
      createdMs: now,
      canceled: false,
      deliverer_name: DELIVERERS[id % DELIVERERS.length],
    };
    this.log(sale, 'OPEN', 'Integração', now);
    this.log(sale, 'ACTIVE', 'Integração', now);
    await this.store.saveSale(sale);
    return this.view(sale);
  }

  async getSale(id: number) {
    const sale = await this.store.getSale(id);
    if (!sale) throw new RevgasError('not found', 404, { message: 'not found' });
    if (this.advance(sale)) await this.store.saveSale(sale);
    return this.view(sale);
  }

  async cancelSale(id: number) {
    const sale = await this.store.getSale(id);
    if (!sale) throw new RevgasError('not found', 404, { message: 'not found' });
    this.advance(sale);
    if (sale.status === 'CONFIRM') throw new RevgasError('sale already confirmed', 422, { message: 'sale already confirmed' });
    sale.canceled = true;
    sale.status = 'CANCEL';
    sale.canceled_at = new Date(this.now()).toISOString();
    this.log(sale, 'CANCEL', 'Integração', this.now());
    await this.store.saveSale(sale);
    return this.view(sale);
  }

  /** Avança a entrega conforme o tempo que passou desde a criação. */
  private advance(sale: MockSale): boolean {
    if (sale.canceled) return false;
    const speed = this.opts.speed ?? 1;
    const elapsed = (this.now() - sale.createdMs) * speed;
    let changed = false;
    for (const step of STEPS) {
      if (elapsed < step.afterMs) break;
      if (sale.logs.some((l) => l.status === step.status)) continue;
      const at = sale.createdMs + step.afterMs / speed;
      this.log(sale, step.status, sale.deliverer_name!, at);
      changed = true;
      if (step.status === 'WARNING') sale.status = 'WARNING';
      if (step.status === 'CONFIRM') {
        sale.status = 'CONFIRM';
        sale.delivered_at = new Date(at).toISOString();
      }
    }
    return changed;
  }

  private view(sale: MockSale): RevgasSale {
    const { createdMs, canceled, ...rest } = structuredClone(sale);
    void createdMs;
    void canceled;
    return rest;
  }
}
