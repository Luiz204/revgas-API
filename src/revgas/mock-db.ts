import { pool } from '../db/pool.js';
import type { MockSale, MockStore } from './mock.js';
import type { RevgasCustomer } from './types.js';

/** Store do ERP simulado no Postgres: necessário no deploy serverless (Vercel). */
export class PgMockStore implements MockStore {
  async nextSaleId() {
    return Number((await pool.query("SELECT nextval('mock_revgas_venda_seq') AS id")).rows[0].id);
  }
  async nextCustomerId() {
    return Number((await pool.query("SELECT nextval('mock_revgas_cliente_seq') AS id")).rows[0].id);
  }
  async getSale(id: number) {
    const { rows } = await pool.query('SELECT dados FROM mock_revgas_vendas WHERE id = $1', [id]);
    return (rows[0]?.dados as MockSale) ?? null;
  }
  async saveSale(s: MockSale) {
    await pool.query(
      `INSERT INTO mock_revgas_vendas (id, dados) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET dados = EXCLUDED.dados`,
      [s.id, s],
    );
  }
  async findCustomer(phone55: string) {
    const { rows } = await pool.query('SELECT dados FROM mock_revgas_clientes WHERE telefone = $1', [phone55]);
    return (rows[0]?.dados as RevgasCustomer) ?? null;
  }
  async hasCustomer(id: number) {
    return (await pool.query('SELECT 1 FROM mock_revgas_clientes WHERE id = $1', [id])).rowCount! > 0;
  }
  async saveCustomer(c: RevgasCustomer) {
    await pool.query('INSERT INTO mock_revgas_clientes (id, telefone, dados) VALUES ($1, $2, $3)', [c.id, c.phones?.[0] ?? null, c]);
  }
}
