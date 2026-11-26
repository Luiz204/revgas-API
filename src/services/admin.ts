import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { naoEncontrado } from '../http/errors.js';
import type { RevgasApi } from '../revgas/index.js';

/** Visão do gestor: pedidos, números do dia, catálogo e estado da integração. */
export class AdminService {
  constructor(private readonly revgas: RevgasApi) {}

  async listarPedidos(f: { etapa?: string; de?: Date; ate?: Date; telefone?: string; limite: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (f.etapa) add('p.etapa = ?', f.etapa);
    if (f.de) add('p.criado_em >= ?', f.de);
    if (f.ate) add('p.criado_em <= ?', f.ate);
    if (f.telefone) add('c.telefone = ?', f.telefone.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, ''));
    params.push(f.limite);
    const { rows } = await pool.query(
      `SELECT p.id, p.numero, p.etapa, p.status, p.total, p.pagamento, p.troco_para, p.canal, p.endereco, p.entregador,
              p.revgas_sale_id, p.erro, p.criado_em, p.saiu_em, p.entregue_em, p.cancelado_em,
              c.nome AS cliente_nome, c.telefone AS cliente_telefone, c.revgas_customer_id,
              (SELECT string_agg(i.quantidade || 'x ' || i.descricao, ' + ' ORDER BY i.id) FROM pedido_itens i WHERE i.pedido_id = p.id) AS itens
         FROM pedidos p JOIN clientes c ON c.id = p.cliente_id
         ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY p.criado_em DESC LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  /** Números do período (padrão: hoje, no fuso do depósito). */
  async resumo(de?: Date, ate?: Date) {
    const ini = de ?? inicioDoDia(env.TIMEZONE);
    const fim = ate ?? new Date(Date.now() + 60_000);
    const q = (sql: string) => pool.query(sql, [ini, fim]).then((r) => r.rows);
    const [tot, porEtapa, porProduto, porPagamento, porCanal] = await Promise.all([
      q(`SELECT count(*)::int AS pedidos,
                count(*) FILTER (WHERE etapa = 'ENTREGUE')::int AS entregues,
                count(*) FILTER (WHERE etapa IN ('RECEBIDO','COM_ENTREGADOR','A_CAMINHO'))::int AS em_andamento,
                count(*) FILTER (WHERE etapa = 'CANCELADO')::int AS cancelados,
                count(*) FILTER (WHERE etapa IN ('FALHOU','VERIFICAR'))::int AS com_problema,
                COALESCE(sum(total) FILTER (WHERE etapa NOT IN ('CANCELADO','FALHOU','VERIFICAR')), 0)::float AS faturamento,
                avg(extract(epoch FROM entregue_em - criado_em) / 60) FILTER (WHERE entregue_em IS NOT NULL)::float AS minutos_ate_entrega,
                count(DISTINCT cliente_id)::int AS clientes
           FROM pedidos WHERE criado_em BETWEEN $1 AND $2`),
      q(`SELECT etapa, count(*)::int AS pedidos FROM pedidos WHERE criado_em BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT i.descricao, sum(i.quantidade)::int AS unidades, sum(i.quantidade * i.preco_unitario)::float AS valor
           FROM pedido_itens i JOIN pedidos p ON p.id = i.pedido_id
          WHERE p.criado_em BETWEEN $1 AND $2 AND p.etapa NOT IN ('CANCELADO','FALHOU','VERIFICAR')
          GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT pagamento, count(*)::int AS pedidos FROM pedidos WHERE criado_em BETWEEN $1 AND $2 AND etapa NOT IN ('CANCELADO','FALHOU','VERIFICAR') GROUP BY 1 ORDER BY 2 DESC`),
      q(`SELECT canal, count(*)::int AS pedidos FROM pedidos WHERE criado_em BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 2 DESC`),
    ]);
    const t = tot[0];
    return {
      periodo: { de: ini, ate: fim },
      ...t,
      minutos_ate_entrega: t.minutos_ate_entrega === null ? null : Math.round(t.minutos_ate_entrega * 10) / 10,
      ticket_medio: t.pedidos - t.cancelados - t.com_problema > 0 ? Math.round((t.faturamento / (t.pedidos - t.cancelados - t.com_problema)) * 100) / 100 : 0,
      por_etapa: porEtapa,
      por_produto: porProduto,
      por_pagamento: porPagamento,
      por_canal: porCanal,
    };
  }

  async produtos() {
    const { rows } = await pool.query('SELECT * FROM produtos ORDER BY tipo, ordem');
    return rows;
  }

  async atualizarProduto(id: string, d: { preco?: number; preco_vasilhame?: number | null; ativo?: boolean; nome?: string; descricao?: string }) {
    const { rows } = await pool.query(
      `UPDATE produtos SET preco = COALESCE($2, preco), preco_vasilhame = CASE WHEN $3::boolean THEN $4 ELSE preco_vasilhame END,
              ativo = COALESCE($5, ativo), nome = COALESCE($6, nome), descricao = COALESCE($7, descricao), atualizado_em = now()
        WHERE id = $1 RETURNING *`,
      [id, d.preco ?? null, d.preco_vasilhame !== undefined, d.preco_vasilhame ?? null, d.ativo ?? null, d.nome ?? null, d.descricao ?? null],
    );
    if (!rows[0]) throw naoEncontrado('Produto');
    return rows[0];
  }

  /** Mostra o que a KEY da RevGás libera — o backend se adapta a isso. */
  async integracao() {
    let scopes = null;
    let erro = null;
    try {
      scopes = await this.revgas.scopes();
    } catch (e) {
      erro = e instanceof Error ? e.message : String(e);
    }
    return {
      modo: env.REVGAS_MODE,
      estabelecimento: env.REVGAS_ESTABLISHMENT_ID,
      broadcast: env.REVGAS_BROADCAST,
      chave: scopes,
      comportamento: scopes?.clientes
        ? 'Chave com acesso a CLIENTES: o cliente é buscado/cadastrado no ERP e a venda sai com customer_id.'
        : 'Chave só de VENDAS: o cliente fica na base da API e nome/telefone vão na observação da venda.',
      erro,
    };
  }
}

function inicioDoDia(timeZone: string) {
  const agora = new Date();
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(agora)
      .map((x) => [x.type, x.value]),
  );
  const decorrido = (+p.hour * 3600 + +p.minute * 60 + +p.second) * 1000 + agora.getMilliseconds();
  return new Date(agora.getTime() - decorrido);
}
