/**
 * Camada de conversa: transforma as regras do backend em "mensagem + botões".
 *
 * Qualquer canal (Typebot, WhatsApp/Whaticket, Telegram, Instagram, site) só precisa:
 *   1. mostrar `mensagem`
 *   2. desenhar `botoes`
 *   3. mandar de volta o `id` do botão clicado para o próximo endpoint
 * A lógica, os preços e a linguagem ficam todos aqui no backend.
 */
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { relogio } from '../domain/horario.js';
import { B, M, brl, itensTexto, primeiroNome, saudacao, sugestoesTroco, type Botao } from '../domain/mensagens.js';
import { podeCancelar } from '../domain/status.js';
import { AppError } from '../http/errors.js';
import { enderecoDoCliente, normalizarTelefone, type Endereco } from './clientes.js';
import { itensParaResumo, PedidosService, type FormaPagamento, type ItemPedido } from './pedidos.js';

export interface RespostaBot {
  mensagem: string;
  botoes: Botao[];
  [k: string]: unknown;
}

export class BotService {
  constructor(
    private readonly pedidos: PedidosService,
    private readonly agora: () => Date = () => new Date(),
  ) {}

  private saud() {
    return saudacao(Math.floor(relogio(this.agora(), env.TIMEZONE).minutos / 60));
  }

  /** Primeira mensagem do cliente, em qualquer canal. */
  async inicio(telefoneBruto: string, nome?: string): Promise<RespostaBot> {
    const cliente = await this.pedidos.clientes.identificar(pool, telefoneBruto, nome);
    const nomeCurto = primeiroNome(cliente.nome);
    const endereco = enderecoDoCliente(cliente);
    const base = { cliente: { nome: cliente.nome, telefone: cliente.telefone, conhecido: !!endereco, endereco }, aberto: this.pedidos.aberto() };

    const atual = await this.pedidos.atualDoTelefone(cliente.telefone);
    if (atual) {
      const botoes = [B.status, ...(podeCancelar(atual.etapa) ? [B.cancelar] : []), B.maisAlgo, B.atendente];
      return { ...base, pedidoAtual: resumoPedido(atual), mensagem: M.boasVindasComAberto(this.saud(), nomeCurto, this.pedidos.mensagemStatus(atual)), botoes };
    }

    if (!this.pedidos.aberto()) {
      try {
        this.pedidos.garantirAberto();
      } catch (e) {
        return { ...base, mensagem: (e as Error).message, botoes: [B.atendente] };
      }
    }

    const ultimo = await this.pedidos.ultimoParaRepetir(cliente.id);
    if (ultimo && nomeCurto) {
      const resumo = itensTexto(ultimo.itens.map((i) => ({ descricao: ultimo.pedido.itens.find((x) => x.produto_id === i.produto)!.descricao, quantidade: i.quantidade, precoUnitario: 0 })));
      return {
        ...base,
        ultimoPedido: { numero: ultimo.pedido.numero, itens: ultimo.itens, pagamento: ultimo.pedido.pagamento },
        mensagem: M.boasVindasComUltimo(this.saud(), nomeCurto, resumo, cliente.telefone),
        botoes: [B.repetir(resumo), B.gas, B.agua, B.atendente],
      };
    }
    const mensagem = nomeCurto ? M.boasVindasConhecido(this.saud(), nomeCurto, cliente.telefone) : M.boasVindasNovo(this.saud(), env.NOME_DEPOSITO, cliente.telefone);
    return { ...base, mensagem, botoes: [B.gas, B.agua, B.atendente] };
  }

  /** Botões de produto, com preço. */
  async produtos(tipo: 'GAS' | 'AGUA'): Promise<RespostaBot> {
    const { rows } = await pool.query(`SELECT id, nome, descricao, preco FROM produtos WHERE ativo AND tipo = $1 ORDER BY ordem, nome`, [tipo]);
    if (!rows.length) return { mensagem: 'Agora tô sem esse produto. Quer falar com o atendente?', botoes: [B.atendente], produtos: [] };
    const linhas = rows.map((p) => `${p.nome} (${p.descricao}): ${brl(Number(p.preco))}`);
    return {
      mensagem: [tipo === 'GAS' ? M.escolherGas : M.escolherAgua, ...linhas].join('\n'),
      botoes: rows.map((p) => ({ id: p.id, texto: `${p.nome} · ${brl(Number(p.preco))}` })),
      produtos: rows.map((p) => ({ id: p.id, nome: p.nome, descricao: p.descricao, preco: Number(p.preco) })),
      // próxima pergunta, depois que o cliente escolher o produto
      quantidade: { mensagem: M.quantidade, botoes: [1, 2, 3].map((n) => ({ id: String(n), texto: String(n) })) },
    };
  }

  /** Menu principal (ex.: depois de "Pedir mais"). */
  menu(): RespostaBot {
    return { mensagem: M.menu, botoes: [B.gas, B.agua] };
  }

  /** Depois de escolher produto/quantidade: pergunta do casco (gás) ou segue para endereço. */
  async item(produtoId: string, quantidade: number): Promise<RespostaBot> {
    const { rows } = await pool.query('SELECT * FROM produtos WHERE id = $1 AND ativo', [produtoId]);
    const p = rows[0];
    if (!p) throw new AppError(422, 'PRODUTO_INDISPONIVEL', 'Esse produto não tá disponível agora.');
    if (quantidade > env.MAX_UNIDADES_POR_ITEM) {
      return { mensagem: M.limiteQuantidade(env.MAX_UNIDADES_POR_ITEM), botoes: [B.atendente], podeSeguir: false };
    }
    if (p.tipo === 'GAS' && p.vasilhame_product_id) {
      return {
        mensagem: M.temVasilhame(quantidade),
        botoes: [{ id: 'TEM_VASILHAME', texto: 'Tenho' }, { id: 'SEM_VASILHAME', texto: `Não tenho (+ ${brl(Number(p.preco_vasilhame))} o casco)` }],
        perguntarVasilhame: true,
        podeSeguir: true,
      };
    }
    return { mensagem: '', botoes: [], perguntarVasilhame: false, podeSeguir: true };
  }

  /** Endereço: confirma o salvo ou pede um novo. */
  async endereco(telefone: string): Promise<RespostaBot> {
    const c = await this.pedidos.clientes.identificar(pool, telefone);
    const e = enderecoDoCliente(c);
    const campos = [
      { id: 'rua', rotulo: 'Rua', obrigatorio: true },
      { id: 'numero', rotulo: 'Número', obrigatorio: true },
      { id: 'bairro', rotulo: 'Bairro', obrigatorio: true },
      { id: 'referencia', rotulo: 'Ponto de referência (opcional)', obrigatorio: false },
    ];
    if (e) return { mensagem: M.confirmarEndereco(e), botoes: [B.sim(), B.nao('Outro endereço')], enderecoSalvo: e, novoEndereco: { mensagem: M.outroEndereco, campos } };
    return { mensagem: M.pedirEndereco, botoes: [], enderecoSalvo: null, novoEndereco: { mensagem: M.pedirEndereco, campos } };
  }

  /** Carrinho: calcula o total e pergunta a forma de pagamento (com sugestões de troco). */
  async carrinho(itens: ItemPedido[]): Promise<RespostaBot> {
    const { linhas, total } = await this.pedidos.cotar(pool, itens);
    return {
      total,
      itens: itensParaResumo(linhas),
      mensagem: `Deu ${brl(total)}. ${M.pagamento}`,
      botoes: [{ id: 'PIX', texto: 'Pix' }, { id: 'DINHEIRO', texto: 'Dinheiro' }, { id: 'CARTAO', texto: 'Cartão' }],
      cartao: { mensagem: M.cartao, botoes: [{ id: 'DEBITO', texto: 'Débito' }, { id: 'CREDITO', texto: 'Crédito' }] },
      troco: { mensagem: M.troco(total), botoes: sugestoesTroco(total) },
    };
  }

  /** Resumo para o cliente conferir antes de mandar. */
  async resumo(input: { telefone: string; itens: ItemPedido[]; endereco?: Endereco; pagamento: { forma: FormaPagamento; trocoPara?: number } }): Promise<RespostaBot> {
    const c = await this.pedidos.clientes.identificar(pool, input.telefone);
    const endereco = input.endereco ?? enderecoDoCliente(c);
    if (!endereco) throw new AppError(422, 'ENDERECO_OBRIGATORIO', M.pedirEndereco);
    const { linhas, total } = await this.pedidos.cotar(pool, input.itens);
    const troco = input.pagamento.forma === 'DINHEIRO' ? input.pagamento.trocoPara : undefined;
    if (troco !== undefined && troco <= total) throw new AppError(422, 'TROCO_INVALIDO', M.trocoInvalido(total));
    return {
      total,
      itens: itensParaResumo(linhas),
      endereco,
      precisaNome: !c.nome,
      perguntaNome: M.pedirNome,
      mensagem: M.resumo({ itens: itensParaResumo(linhas), total, endereco, pagamento: input.pagamento.forma, troco }),
      botoes: [B.confirmar, B.mudar],
    };
  }

  /** "O de sempre": monta o pedido igual ao último e mostra o resumo pra confirmar. */
  async repetir(telefone: string): Promise<RespostaBot> {
    const c = await this.pedidos.clientes.identificar(pool, telefone);
    const ultimo = await this.pedidos.ultimoParaRepetir(c.id);
    const endereco = enderecoDoCliente(c);
    if (!ultimo || !endereco) return { mensagem: M.boasVindasNovo(this.saud(), env.NOME_DEPOSITO, c.telefone), botoes: [B.gas, B.agua] };
    const pagamento = { forma: ultimo.pedido.pagamento, trocoPara: ultimo.pedido.pagamento === 'DINHEIRO' ? ultimo.pedido.troco_para ?? undefined : undefined };
    const r = await this.resumo({ telefone, itens: ultimo.itens, endereco, pagamento }).catch(async (e) => {
      // o troco antigo pode não servir mais (preço mudou): repete sem troco
      if (e instanceof AppError && e.code === 'TROCO_INVALIDO') {
        pagamento.trocoPara = undefined;
        return this.resumo({ telefone, itens: ultimo.itens, endereco, pagamento });
      }
      throw e;
    });
    return { ...r, pedido: { itens: ultimo.itens, endereco, pagamento } };
  }

  /** "Cadê meu pedido?" */
  async status(telefone: string): Promise<RespostaBot> {
    const p = await this.pedidos.atualDoTelefone(telefone);
    if (!p) return { mensagem: M.semPedido, botoes: [B.gas, B.agua], pedido: null };
    const botoes = [...(podeCancelar(p.etapa) ? [B.cancelar] : []), B.atendente];
    return { mensagem: this.pedidos.mensagemStatus(p), botoes, pedido: resumoPedido(p) };
  }

  async cancelar(telefone: string): Promise<RespostaBot> {
    const p = await this.pedidos.atualDoTelefone(telefone);
    if (!p) return { mensagem: M.semPedido, botoes: [B.gas, B.agua] };
    const r = await this.pedidos.cancelar(p.id);
    return { mensagem: r.mensagem, botoes: [B.gas, B.agua], pedido: resumoPedido(r.pedido) };
  }

  atendente(telefone: string): RespostaBot {
    // No Whaticket, o canal transfere a conversa para a fila de atendimento humano.
    return { mensagem: M.atendente, botoes: [], transferirParaHumano: true, telefone: normalizarTelefone(telefone) };
  }
}

function resumoPedido(p: Awaited<ReturnType<PedidosService['detalhe']>>) {
  if (!p) return null;
  return { id: p.id, numero: p.numero, etapa: p.etapa, entregador: p.entregador, total: p.total, revgasSaleId: p.revgas_sale_id };
}
