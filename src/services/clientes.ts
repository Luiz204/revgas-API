import { env } from '../config/env.js';
import type { Db } from '../db/pool.js';
import { AppError } from '../http/errors.js';
import { RevgasError, type RevgasApi } from '../revgas/index.js';

export interface Endereco {
  rua: string;
  numero: string;
  bairro: string;
  cidade?: string;
  uf?: string;
  complemento?: string | null;
  referencia?: string | null;
}

export interface Cliente {
  id: string;
  telefone: string;
  nome: string | null;
  revgas_customer_id: number | null;
  rua: string | null;
  numero: string | null;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  complemento: string | null;
  referencia: string | null;
}

/** Aceita "(86) 99999-0001", "+55 86 99999-0001", "5586999990001"… e devolve "86999990001". */
export function normalizarTelefone(bruto: string): string {
  let d = (bruto ?? '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) throw new AppError(400, 'TELEFONE_INVALIDO', 'Telefone inválido: use DDD + número');
  return d;
}
/** Formato que o ERP RevGás usa em `phones`: 55 + DDD + número. */
export const telefoneRevgas = (t: string) => `55${t}`;

export function enderecoDoCliente(c: Cliente): Endereco | null {
  if (!c.rua || !c.numero || !c.bairro) return null;
  return { rua: c.rua, numero: c.numero, bairro: c.bairro, cidade: c.cidade ?? undefined, uf: c.uf ?? undefined, complemento: c.complemento, referencia: c.referencia };
}

export class ClientesService {
  constructor(private readonly revgas: RevgasApi) {}

  /**
   * Identifica o cliente pelo telefone, venha de onde vier (WhatsApp, Telegram, site…).
   * 1. procura/cria na base local;
   * 2. se a chave da RevGás tem acesso a CLIENTES, procura no ERP pelo telefone e
   *    aproveita o cadastro de lá (nome e endereço de quem já compra por telefone).
   */
  async identificar(db: Db, telefoneBruto: string, nome?: string | null): Promise<Cliente> {
    const telefone = normalizarTelefone(telefoneBruto);
    const nomeLimpo = nome?.trim() ? nome.trim().slice(0, 80) : null;
    const { rows } = await db.query<Cliente>(
      `INSERT INTO clientes (telefone, nome) VALUES ($1, $2)
       ON CONFLICT (telefone) DO UPDATE SET nome = COALESCE(clientes.nome, EXCLUDED.nome), atualizado_em = now()
       RETURNING *`,
      [telefone, nomeLimpo],
    );
    let cliente = rows[0];

    if (!cliente.revgas_customer_id && (await this.temAcessoClientes())) {
      try {
        const erp = await this.revgas.findCustomerByPhone(telefoneRevgas(telefone));
        if (erp) {
          const r = await db.query<Cliente>(
            `UPDATE clientes SET revgas_customer_id = $2,
                nome = COALESCE(nome, $3),
                rua = COALESCE(rua, $4), numero = COALESCE(numero, $5), bairro = COALESCE(bairro, $6),
                cidade = COALESCE(cidade, $7), uf = COALESCE(uf, $8),
                complemento = COALESCE(complemento, $9), referencia = COALESCE(referencia, $10), atualizado_em = now()
              WHERE id = $1 RETURNING *`,
            [cliente.id, erp.id, erp.name || null, erp.location || null, erp.number || null, erp.neighborhood || null,
              erp.city || null, erp.state_federation || null, erp.complement || null, erp.landmark || null],
          );
          cliente = r.rows[0];
        }
      } catch (err) {
        // Consultar o cadastro é um "extra": se o ERP falhar aqui, o atendimento segue.
        console.warn('[clientes] busca no ERP falhou:', err instanceof Error ? err.message : err);
      }
    }
    return cliente;
  }

  /** Garante o cliente no ERP antes da venda (só com chave que acessa clientes). Nunca impede a venda. */
  async garantirNoErp(db: Db, c: Cliente, endereco: Endereco): Promise<number | null> {
    if (c.revgas_customer_id) return c.revgas_customer_id;
    if (!(await this.temAcessoClientes())) return null;
    try {
      const novo = await this.revgas.createCustomer({
        name: c.nome ?? `Cliente ${c.telefone}`,
        type: 'PHYSICAL',
        phones: [telefoneRevgas(c.telefone)],
        location: endereco.rua,
        number: endereco.numero,
        neighborhood: endereco.bairro,
        city: endereco.cidade ?? env.CIDADE_PADRAO,
        state_federation: endereco.uf ?? env.UF_PADRAO,
        complement: endereco.complemento ?? undefined,
        landmark: endereco.referencia ?? undefined,
      });
      await db.query('UPDATE clientes SET revgas_customer_id = $2 WHERE id = $1', [c.id, novo.id]);
      return novo.id;
    } catch (err) {
      console.warn('[clientes] cadastro no ERP falhou, venda segue sem customer_id:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  async salvarEndereco(db: Db, clienteId: string, e: Endereco) {
    await db.query(
      `UPDATE clientes SET rua=$2, numero=$3, bairro=$4, cidade=$5, uf=$6, complemento=$7, referencia=$8, atualizado_em=now() WHERE id=$1`,
      [clienteId, e.rua, e.numero, e.bairro, e.cidade ?? env.CIDADE_PADRAO, e.uf ?? env.UF_PADRAO, e.complemento ?? null, e.referencia ?? null],
    );
  }

  async atualizarNome(db: Db, clienteId: string, nome: string) {
    await db.query('UPDATE clientes SET nome = $2, atualizado_em = now() WHERE id = $1', [clienteId, nome.trim().slice(0, 80)]);
  }

  async temAcessoClientes(): Promise<boolean> {
    try {
      return (await this.revgas.scopes()).clientes;
    } catch (err) {
      if (err instanceof RevgasError) return false;
      return false;
    }
  }
}
