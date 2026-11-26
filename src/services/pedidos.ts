import { env } from '../config/env.js';
import { pool, withTransaction, type Db } from '../db/pool.js';
import { estaAberto, parseHorario, proximaAbertura } from '../domain/horario.js';
import { M, primeiroNome, type ItemResumo } from '../domain/mensagens.js';
import { ETAPAS_ABERTAS, etapaDaVenda, podeCancelar, type Etapa } from '../domain/status.js';
import { AppError, naoEncontrado } from '../http/errors.js';
import { RevgasError, type RevgasApi, type RevgasPaymentType } from '../revgas/index.js';
import { ClientesService, enderecoDoCliente, normalizarTelefone, type Cliente, type Endereco } from './clientes.js';

export type FormaPagamento = 'PIX' | 'DINHEIRO' | 'DEBITO' | 'CREDITO';
const PAGAMENTO_REVGAS: Record<FormaPagamento, RevgasPaymentType> = {
  PIX: 'PIX',
  DINHEIRO: 'MONEY',
  DEBITO: 'CARTAO_DE_DEBITO',
  CREDITO: 'CARTAO_DE_CREDITO',
};

export interface ItemPedido {
  produto: string; // id do nosso catálogo: P13, P20, P45, AGUA20…
  quantidade: number;
  /** Gás: o cliente tem o botijão vazio pra trocar? Se não tiver, vende o casco junto. Padrão: tem. */
  temVasilhame?: boolean;
}

export interface NovoPedido {
  chave: string; // idempotência: mesmo valor = mesmo pedido
  canal?: string;
  telefone: string;
  nome?: string;
  itens: ItemPedido[];
  endereco?: Endereco;
  pagamento: { forma: FormaPagamento; trocoPara?: number };
  observacao?: string;
  /** O cliente já tem um pedido em andamento e quer pedir MAIS (não é clique repetido). */
  adicional?: boolean;
}

export interface Linha {
  produtoId: string;
  revgasProductId: number;
  descricao: string;
  quantidade: number;
  precoUnitario: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const horario = parseHorario(env.HORARIO_FUNCIONAMENTO);

export class PedidosService {
  readonly clientes: ClientesService;
  constructor(
    private readonly revgas: RevgasApi,
    private readonly agora: () => Date = () => new Date(),
  ) {
    this.clientes = new ClientesService(revgas);
  }

  // ------------------------------------------------------------------ regras
  aberto() {
    return estaAberto(horario, this.agora(), env.TIMEZONE);
  }
  garantirAberto() {
    if (!this.aberto()) {
      const msg = M.fechado(proximaAbertura(horario, this.agora(), env.TIMEZONE), env.TELEFONE_DEPOSITO);
      throw new AppError(409, 'FECHADO', msg);
    }
  }

  /** Monta as linhas do pedido a partir do catálogo: preço do nosso cadastro, casco quando falta. */
  async cotar(db: Db, itens: ItemPedido[]): Promise<{ linhas: Linha[]; total: number }> {
    if (!itens.length) throw new AppError(422, 'SEM_ITENS', 'Escolha pelo menos um produto.');
    const ids = [...new Set(itens.map((i) => i.produto))];
    const { rows } = await db.query('SELECT * FROM produtos WHERE id = ANY($1::text[])', [ids]);
    const cat = new Map(rows.map((p) => [p.id as string, p]));
    const linhas: Linha[] = [];
    for (const item of itens) {
      const p = cat.get(item.produto);
      if (!p || !p.ativo) throw new AppError(422, 'PRODUTO_INDISPONIVEL', `Esse produto não tá disponível agora.`, { produto: item.produto });
      if (item.quantidade > env.MAX_UNIDADES_POR_ITEM) {
        throw new AppError(422, 'QUANTIDADE_ACIMA_DO_LIMITE', M.limiteQuantidade(env.MAX_UNIDADES_POR_ITEM));
      }
      linhas.push({ produtoId: p.id, revgasProductId: Number(p.revgas_product_id), descricao: p.nome, quantidade: item.quantidade, precoUnitario: Number(p.preco) });
      if (p.tipo === 'GAS' && item.temVasilhame === false) {
        if (!p.vasilhame_product_id || p.preco_vasilhame === null) {
          throw new AppError(422, 'SEM_VASILHAME', `Não tenho casco de ${p.nome} pra vender agora. Fala com o atendente.`);
        }
        linhas.push({
          produtoId: `${p.id}-CASCO`,
          revgasProductId: Number(p.vasilhame_product_id),
          descricao: `Casco ${p.nome.replace(/^Botijão /, '')}`,
          quantidade: item.quantidade,
          precoUnitario: Number(p.preco_vasilhame),
        });
      }
    }
    return { linhas, total: r2(linhas.reduce((s, l) => s + l.quantidade * l.precoUnitario, 0)) };
  }

  // ------------------------------------------------------------------ criação
  async criar(input: NovoPedido): Promise<{ pedido: PedidoDetalhe; jaExistia: boolean; mensagem: string }> {
    // 1) Idempotência: o mesmo clique (mesma chave) devolve o mesmo pedido, nunca cria outro.
    const existente = await this.porChave(input.chave);
    if (existente) return { pedido: existente, jaExistia: true, mensagem: this.mensagemStatus(existente) };

    this.garantirAberto();
    const telefone = normalizarTelefone(input.telefone);

    const prep = await withTransaction(async (db) => {
      const cliente = await this.clientes.identificar(db, telefone, input.nome);
      // trava o cliente: dois pedidos simultâneos do mesmo telefone não passam juntos
      await db.query('SELECT 1 FROM clientes WHERE id = $1 FOR UPDATE', [cliente.id]);
      if (input.nome && !cliente.nome) await this.clientes.atualizarNome(db, cliente.id, input.nome);

      // 2) Um pedido em andamento por vez (o "adicional" libera pedir mais; em VERIFICAR, nunca)
      const aberto = await this.abertoDoCliente(db, cliente.id);
      if (aberto && (aberto.etapa === 'VERIFICAR' || !input.adicional)) {
        throw new AppError(409, 'PEDIDO_EM_ANDAMENTO',
          aberto.etapa === 'VERIFICAR' ? M.pedidoEmVerificacao(env.TELEFONE_DEPOSITO) : M.jaTemPedido(this.mensagemStatus(aberto)),
          { pedidoAtual: aberto.numero });
      }

      // 3) Endereço: o informado agora, ou o último usado
      const endereco = input.endereco ?? enderecoDoCliente(cliente);
      if (!endereco) throw new AppError(422, 'ENDERECO_OBRIGATORIO', M.pedirEndereco);
      const faltando = [!endereco.rua?.trim() && 'a rua', !endereco.numero?.trim() && 'o número', !endereco.bairro?.trim() && 'o bairro'].filter(Boolean) as string[];
      if (faltando.length) throw new AppError(422, 'ENDERECO_INCOMPLETO', M.enderecoIncompleto(faltando));
      const end: Endereco = { ...endereco, cidade: endereco.cidade || env.CIDADE_PADRAO, uf: endereco.uf || env.UF_PADRAO };

      // 4) Preço e total
      const { linhas, total } = await this.cotar(db, input.itens);
      const troco = input.pagamento.forma === 'DINHEIRO' ? input.pagamento.trocoPara : undefined;
      if (troco !== undefined && troco <= total) throw new AppError(422, 'TROCO_INVALIDO', M.trocoInvalido(total));

      // 5) Grava o pedido ANTES de chamar a RevGás (status PENDENTE)
      const ins = await db.query(
        `INSERT INTO pedidos (cliente_id, canal, chave, status, etapa, total, pagamento, troco_para, endereco, observacao)
         VALUES ($1,$2,$3,'PENDENTE','RECEBIDO',$4,$5,$6,$7,$8)
         ON CONFLICT (chave) DO NOTHING RETURNING id, numero`,
        [cliente.id, input.canal ?? 'WHATSAPP', input.chave, total, input.pagamento.forma, troco ?? null, end, input.observacao ?? null],
      );
      if (!ins.rows[0]) return null; // outra requisição com a mesma chave chegou junto
      for (const l of linhas) {
        await db.query(
          `INSERT INTO pedido_itens (pedido_id, produto_id, revgas_product_id, descricao, quantidade, preco_unitario) VALUES ($1,$2,$3,$4,$5,$6)`,
          [ins.rows[0].id, l.produtoId, l.revgasProductId, l.descricao, l.quantidade, l.precoUnitario],
        );
      }
      await this.clientes.salvarEndereco(db, cliente.id, end);
      const atualizado = (await db.query<Cliente>('SELECT * FROM clientes WHERE id = $1', [cliente.id])).rows[0];
      return { id: ins.rows[0].id as string, numero: ins.rows[0].numero as number, cliente: atualizado, end, linhas, total, troco };
    });

    if (!prep) {
      const p = (await this.porChave(input.chave))!;
      return { pedido: p, jaExistia: true, mensagem: this.mensagemStatus(p) };
    }

    // 6) Cliente no ERP (só se a KEY tiver acesso a clientes) e venda
    const customerId = await this.clientes.garantirNoErp(pool, prep.cliente, prep.end);
    const observacao = [
      env.REVGAS_OBSERVATION_PREFIX || null,
      `Cliente: ${prep.cliente.nome ?? 'não informado'}`,
      `Tel: ${prep.cliente.telefone}`,
      prep.troco ? `Troco para R$ ${prep.troco.toFixed(2)}` : null,
      input.observacao || null,
      `Canal: ${input.canal ?? 'WHATSAPP'}`,
      `[pedido:${prep.numero}]`,
    ].filter(Boolean).join(' | ');

    try {
      const sale = await this.revgas.createSale({
        establishment_id: env.REVGAS_ESTABLISHMENT_ID,
        customer_id: customerId ?? undefined,
        channel: input.canal === 'TELEFONE' ? 'DISK' : 'WHATSAPP',
        origin: 'INTEGRATION',
        option: 'NORMAL',
        broadcast: env.REVGAS_BROADCAST,
        location: prep.end.rua,
        number: prep.end.numero,
        neighborhood: prep.end.bairro,
        city: prep.end.cidade,
        state_federation: prep.end.uf,
        complement: prep.end.complemento ?? undefined,
        landmark: prep.end.referencia ?? undefined,
        observation: observacao,
        products: prep.linhas.map((l) => ({ product_id: l.revgasProductId, quantity: l.quantidade, value: l.precoUnitario })),
        payments: [{ payment_type: PAGAMENTO_REVGAS[input.pagamento.forma], value: prep.total }],
      });
      const est = etapaDaVenda(sale);
      await pool.query(
        `UPDATE pedidos SET revgas_sale_id=$2, status=$3, etapa=$4, entregador=$5, payload_revgas=$6, sincronizado_em=$7, atualizado_em=now() WHERE id=$1`,
        [prep.id, sale.id, sale.status, est.etapa, est.entregador, sale, this.agora()],
      );
    } catch (err) {
      // 4xx: a RevGás recusou, nada foi criado. Timeout/5xx: pode ter sido criada -> VERIFICAR (não repetir às cegas).
      const recusou = err instanceof RevgasError && err.status >= 400 && err.status < 500;
      const etapa: Etapa = recusou ? 'FALHOU' : 'VERIFICAR';
      await pool.query(`UPDATE pedidos SET status=$2, etapa=$2, erro=$3, atualizado_em=now() WHERE id=$1`, [
        prep.id, etapa, err instanceof Error ? err.message : String(err),
      ]);
      throw new AppError(recusou ? 502 : 504, recusou ? 'ERP_RECUSOU' : 'ERP_SEM_RESPOSTA',
        recusou ? M.erroSistema(env.TELEFONE_DEPOSITO) : M.pedidoEmVerificacao(env.TELEFONE_DEPOSITO), { pedido: prep.numero });
    }

    const pedido = (await this.detalhe(prep.id))!;
    return { pedido, jaExistia: false, mensagem: M.pedidoCriado(primeiroNome(prep.cliente.nome), prep.numero, env.PRAZO_ENTREGA) };
  }

  // ------------------------------------------------------------------ acompanhamento
  /** Atualiza o pedido com o status real da RevGás (que não tem webhook de vendas). */
  async sincronizar(id: string, maxIdadeMs = 0): Promise<PedidoDetalhe> {
    const p = await this.detalhe(id);
    if (!p) throw naoEncontrado('Pedido');
    if (!p.revgas_sale_id || !ETAPAS_ABERTAS.includes(p.etapa) || p.etapa === 'VERIFICAR') return p;
    if (maxIdadeMs && p.sincronizado_em && +this.agora() - +new Date(p.sincronizado_em) < maxIdadeMs) return p;
    const sale = await this.revgas.getSale(p.revgas_sale_id);
    const est = etapaDaVenda(sale);
    await pool.query(
      `UPDATE pedidos SET status=$2, etapa=$3, entregador=COALESCE($4, entregador), saiu_em=COALESCE(saiu_em,$5),
              entregue_em=COALESCE(entregue_em,$6), cancelado_em=COALESCE(cancelado_em,$7), payload_revgas=$8,
              sincronizado_em=$9, atualizado_em=now() WHERE id=$1`,
      [id, sale.status, est.etapa, est.entregador, est.saiuEm, est.entregueEm, est.canceladoEm, sale, this.agora()],
    );
    return (await this.detalhe(id))!;
  }

  /** Atualiza os pedidos abertos. Cada pedido é consultado no máximo a cada 10 s (limite de 1 req/s da RevGás). */
  async sincronizarAbertos(limite = 20) {
    const { rows } = await pool.query(
      `SELECT id FROM pedidos WHERE revgas_sale_id IS NOT NULL AND etapa = ANY($1::text[]) AND etapa <> 'VERIFICAR'
        AND criado_em > now() - interval '2 days' ORDER BY sincronizado_em NULLS FIRST LIMIT $2`,
      [ETAPAS_ABERTAS, limite],
    );
    let ok = 0;
    for (const r of rows) {
      try {
        await this.sincronizar(r.id, 10_000);
        ok++;
      } catch (err) {
        console.error('[sync]', r.id, err instanceof Error ? err.message : err);
      }
    }
    return { verificados: rows.length, atualizados: ok };
  }

  /** Pedido em andamento do cliente, já atualizado com a RevGás. */
  async atualDoTelefone(telefone: string): Promise<PedidoDetalhe | null> {
    const t = normalizarTelefone(telefone);
    const { rows } = await pool.query(
      `SELECT p.id FROM pedidos p JOIN clientes c ON c.id = p.cliente_id
        WHERE c.telefone = $1 AND p.etapa = ANY($2::text[]) ORDER BY p.criado_em DESC LIMIT 1`,
      [t, ETAPAS_ABERTAS],
    );
    if (!rows[0]) return null;
    return this.sincronizar(rows[0].id, 5_000);
  }

  async cancelar(id: string): Promise<{ pedido: PedidoDetalhe; mensagem: string }> {
    const p = await this.sincronizar(id);
    if (p.etapa === 'CANCELADO') return { pedido: p, mensagem: M.cancelado(p.numero) };
    if (!podeCancelar(p.etapa) || !p.revgas_sale_id) {
      throw new AppError(409, 'NAO_PODE_CANCELAR', M.naoDaPraCancelar(p.entregador, env.TELEFONE_DEPOSITO), { etapa: p.etapa });
    }
    await this.revgas.cancelSale(p.revgas_sale_id);
    await pool.query(`UPDATE pedidos SET etapa='CANCELADO', status='CANCEL', cancelado_em=now(), atualizado_em=now() WHERE id=$1`, [id]);
    const atual = await this.sincronizar(id).catch(() => null);
    return { pedido: atual ?? (await this.detalhe(id))!, mensagem: M.cancelado(p.numero) };
  }

  /** O "de sempre": último pedido entregue (ou o último válido), sem o casco (compra de casco é pontual). */
  async ultimoParaRepetir(clienteId: string) {
    const { rows } = await pool.query(
      `SELECT id FROM pedidos WHERE cliente_id = $1 AND etapa NOT IN ('FALHOU','VERIFICAR','CANCELADO')
        ORDER BY (etapa = 'ENTREGUE') DESC, criado_em DESC LIMIT 1`,
      [clienteId],
    );
    if (!rows[0]) return null;
    const p = (await this.detalhe(rows[0].id))!;
    const itens = p.itens.filter((i) => !i.produto_id.endsWith('-CASCO'));
    if (!itens.length) return null;
    return { pedido: p, itens: itens.map((i) => ({ produto: i.produto_id, quantidade: i.quantidade, temVasilhame: true })) };
  }

  // ------------------------------------------------------------------ leitura
  mensagemStatus(p: PedidoDetalhe) {
    return M.status(p.etapa, p.numero, p.entregador, env.PRAZO_ENTREGA, String(p.numero))!;
  }

  async abertoDoCliente(db: Db, clienteId: string): Promise<PedidoDetalhe | null> {
    const { rows } = await db.query(
      `SELECT id FROM pedidos WHERE cliente_id = $1 AND etapa = ANY($2::text[]) ORDER BY criado_em DESC LIMIT 1`,
      [clienteId, ETAPAS_ABERTAS],
    );
    return rows[0] ? this.detalhe(rows[0].id, db) : null;
  }

  async porChave(chave: string) {
    const { rows } = await pool.query('SELECT id FROM pedidos WHERE chave = $1', [chave]);
    return rows[0] ? this.detalhe(rows[0].id) : null;
  }

  async detalhe(id: string, db: Db = pool): Promise<PedidoDetalhe | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const { rows } = await db.query(
      `SELECT p.id, p.numero, p.canal, p.status, p.etapa, p.total, p.pagamento, p.troco_para, p.endereco, p.observacao,
              p.revgas_sale_id, p.entregador, p.erro, p.criado_em, p.saiu_em, p.entregue_em, p.cancelado_em, p.sincronizado_em,
              json_build_object('id', c.id, 'nome', c.nome, 'telefone', c.telefone, 'revgas_customer_id', c.revgas_customer_id) AS cliente,
              COALESCE((SELECT json_agg(json_build_object('produto_id', i.produto_id, 'descricao', i.descricao,
                        'quantidade', i.quantidade, 'preco_unitario', i.preco_unitario) ORDER BY i.id)
                        FROM pedido_itens i WHERE i.pedido_id = p.id), '[]') AS itens
         FROM pedidos p JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $1`,
      [id],
    );
    return (rows[0] as PedidoDetalhe) ?? null;
  }
}

export interface PedidoDetalhe {
  id: string;
  numero: number;
  canal: string;
  status: string;
  etapa: Etapa;
  total: number;
  pagamento: FormaPagamento;
  troco_para: number | null;
  endereco: Endereco;
  observacao: string | null;
  revgas_sale_id: number | null;
  entregador: string | null;
  erro: string | null;
  criado_em: string;
  saiu_em: string | null;
  entregue_em: string | null;
  cancelado_em: string | null;
  sincronizado_em: string | null;
  cliente: { id: string; nome: string | null; telefone: string; revgas_customer_id: number | null };
  itens: { produto_id: string; descricao: string; quantidade: number; preco_unitario: number }[];
}

export const itensParaResumo = (linhas: Linha[]): ItemResumo[] =>
  linhas.map((l) => ({ descricao: l.descricao, quantidade: l.quantidade, precoUnitario: l.precoUnitario }));
