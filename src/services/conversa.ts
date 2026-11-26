/**
 * Motor de conversa: o backend conduz o atendimento inteiro.
 *
 * O canal (Typebot, Whaticket/n8n, Telegram, site) faz só um laço:
 *   POST /api/v1/bot/conversa { sessao, telefone?, nome?, entrada }
 *   → mostra `mensagem`; se `esperando = botao`, desenha `opcoes` e manda de volta o `id` (ou o texto);
 *     se `esperando = texto`, manda o que o cliente digitou; se `fim`, encerra.
 *
 * O estado fica no Postgres (tabela conversas), então o canal não precisa guardar nada.
 */
import { pool } from '../db/pool.js';
import * as I from '../domain/interpretar.js';
import { B, M, type Botao } from '../domain/mensagens.js';
import { AppError } from '../http/errors.js';
import type { BotService } from './bot.js';
import { normalizarTelefone, type Endereco } from './clientes.js';
import type { FormaPagamento, ItemPedido, PedidosService } from './pedidos.js';

type Etapa =
  | 'TELEFONE' | 'MENU' | 'PRODUTO' | 'QUANTIDADE' | 'VASILHAME' | 'ENDERECO_CONFIRMA' | 'ENDERECO_TEXTO'
  | 'PAGAMENTO' | 'CARTAO' | 'TROCO' | 'NOME' | 'CONFIRMAR' | 'POS' | 'FIM';

interface Dados {
  nome?: string;
  tipo?: 'GAS' | 'AGUA';
  produto?: string;
  quantidade?: number;
  itens: ItemPedido[];
  endereco?: Endereco; // undefined = usar o salvo
  pagamento?: { forma: FormaPagamento; trocoPara?: number };
  adicional?: boolean;
  botoes: Botao[];
  total?: number;
  envios: number;
}

interface Estado {
  sessao: string;
  telefone: string | null;
  canal: string;
  etapa: Etapa;
  dados: Dados;
}

export interface RespostaConversa {
  mensagem: string;
  botoes: Botao[];
  opcoes: string[]; // textos dos botões (para "dynamic items" do Typebot)
  ids: string[]; // ids na mesma ordem
  esperando: 'botao' | 'texto' | 'fim';
  etapa: Etapa;
  transferirParaHumano?: boolean;
  pedido?: unknown;
}

const EXPIRA_MS = 30 * 60_000;

export class ConversaService {
  constructor(
    private readonly bot: BotService,
    private readonly pedidos: PedidosService,
    private readonly agora: () => Date = () => new Date(),
  ) {}

  async mensagem(input: { sessao: string; telefone?: string; nome?: string; canal?: string; entrada?: string }): Promise<RespostaConversa> {
    const entrada = (input.entrada ?? '').trim();
    let e = await this.carregar(input.sessao);
    const novo = !e || +this.agora() - e.atualizado > EXPIRA_MS || (e.estado.etapa === 'FIM' && entrada !== '');
    let estado: Estado = novo || !e
      ? { sessao: input.sessao, telefone: null, canal: (input.canal ?? 'WHATSAPP').toUpperCase(), etapa: 'TELEFONE', dados: { itens: [], botoes: [], envios: 0 } }
      : e.estado;
    if (input.nome && !estado.dados.nome) estado.dados.nome = input.nome.trim();
    if (input.telefone && !estado.telefone) {
      try {
        estado.telefone = normalizarTelefone(input.telefone);
      } catch {
        /* o canal mandou algo estranho: pergunta pro cliente */
      }
    }

    let r: RespostaConversa;
    try {
      if (!estado.telefone) {
        r = await this.passoTelefone(estado, novo ? '' : entrada);
      } else if (novo || estado.etapa === 'TELEFONE') {
        r = await this.inicio(estado);
      } else {
        r = await this.passo(estado, entrada);
      }
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      // Regras de negócio viram mensagem pro cliente, nunca erro técnico na tela
      r = this.resp(estado, err.message, err.code === 'PEDIDO_EM_ANDAMENTO' ? [B.maisAlgo, B.status] : [B.atendente], 'POS');
    }
    await this.salvar(estado);
    return r;
  }

  // ------------------------------------------------------------------ etapas
  private async passoTelefone(s: Estado, entrada: string) {
    if (!entrada) return this.resp(s, M.pedirTelefone, [], 'TELEFONE', 'texto');
    try {
      s.telefone = normalizarTelefone(entrada);
    } catch {
      return this.resp(s, M.telefoneInvalido, [], 'TELEFONE', 'texto');
    }
    return this.inicio(s);
  }

  private async inicio(s: Estado) {
    s.dados = { ...s.dados, itens: [], produto: undefined, endereco: undefined, pagamento: undefined, adicional: false };
    const r = await this.bot.inicio(s.telefone!, s.dados.nome);
    if ((r.cliente as { nome?: string })?.nome) s.dados.nome = (r.cliente as { nome: string }).nome;
    return this.resp(s, r.mensagem, r.botoes, r.botoes.length ? 'MENU' : 'FIM', r.botoes.length ? 'botao' : 'fim');
  }

  private async passo(s: Estado, entrada: string): Promise<RespostaConversa> {
    const clicado = this.botaoClicado(s, entrada);
    switch (s.etapa) {
      case 'MENU':
      case 'POS':
        return this.menu(s, clicado ?? I.intencao(entrada), entrada);
      case 'PRODUTO':
        return this.escolherProduto(s, clicado ?? this.produtoPorTexto(s, entrada));
      case 'QUANTIDADE':
        return this.escolherQuantidade(s, Number(clicado ?? I.numero(entrada)));
      case 'VASILHAME': {
        const id = clicado ?? (I.ehNao(entrada) ? 'SEM_VASILHAME' : I.ehSim(entrada) ? 'TEM_VASILHAME' : null);
        if (!id) return this.repetirPergunta(s);
        s.dados.itens.push({ produto: s.dados.produto!, quantidade: s.dados.quantidade!, temVasilhame: id === 'TEM_VASILHAME' });
        return this.perguntarEndereco(s);
      }
      case 'ENDERECO_CONFIRMA': {
        const id = clicado ?? (I.ehSim(entrada) ? 'SIM' : I.ehNao(entrada) ? 'NAO' : null);
        if (id === 'SIM') return this.perguntarPagamento(s);
        if (id === 'NAO') return this.resp(s, M.outroEndereco, [], 'ENDERECO_TEXTO', 'texto');
        // digitou um endereço direto
        return this.receberEndereco(s, entrada);
      }
      case 'ENDERECO_TEXTO':
        return this.receberEndereco(s, entrada);
      case 'PAGAMENTO': {
        const t = entrada.toLowerCase();
        const id = clicado ?? (/pix/.test(t) ? 'PIX' : /dinheiro|especie|espécie/.test(t) ? 'DINHEIRO' : /cart|debito|débito|credito|crédito/.test(t) ? 'CARTAO' : null);
        if (id === 'CARTAO') {
          const c = await this.bot.carrinho(s.dados.itens);
          return this.resp(s, (c.cartao as { mensagem: string }).mensagem, (c.cartao as { botoes: Botao[] }).botoes, 'CARTAO');
        }
        if (id === 'DINHEIRO') {
          const c = await this.bot.carrinho(s.dados.itens);
          return this.resp(s, (c.troco as { mensagem: string }).mensagem, (c.troco as { botoes: Botao[] }).botoes, 'TROCO');
        }
        if (id === 'PIX') {
          s.dados.pagamento = { forma: 'PIX' };
          return this.resumoOuNome(s);
        }
        return this.repetirPergunta(s);
      }
      case 'CARTAO': {
        const t = entrada.toLowerCase();
        const id = clicado ?? (/deb|déb/.test(t) ? 'DEBITO' : /cred|créd/.test(t) ? 'CREDITO' : null);
        if (!id) return this.repetirPergunta(s);
        s.dados.pagamento = { forma: id as FormaPagamento };
        return this.resumoOuNome(s);
      }
      case 'TROCO': {
        const v = clicado ? (clicado === 'SEM_TROCO' ? 0 : Number(clicado.replace('TROCO_', ''))) : I.valor(entrada);
        if (v === null) return this.resp(s, M.trocoTexto, s.dados.botoes, 'TROCO');
        if (v > 0 && s.dados.total !== undefined && v <= s.dados.total) return this.resp(s, M.trocoInvalido(s.dados.total), s.dados.botoes, 'TROCO');
        s.dados.pagamento = { forma: 'DINHEIRO', trocoPara: v || undefined };
        return this.resumoOuNome(s);
      }
      case 'NOME':
        if (entrada.length < 2) return this.resp(s, M.pedirNome, [], 'NOME', 'texto');
        s.dados.nome = entrada.slice(0, 80);
        return this.resumoOuNome(s);
      case 'CONFIRMAR': {
        const id = clicado ?? (I.ehSim(entrada) ? 'CONFIRMAR' : I.ehNao(entrada) ? 'MUDAR' : null);
        if (id === 'MUDAR') return this.inicio(s);
        if (id !== 'CONFIRMAR') return this.repetirPergunta(s);
        return this.enviar(s);
      }
      default:
        return this.inicio(s);
    }
  }

  private async menu(s: Estado, id: string | null, entrada: string): Promise<RespostaConversa> {
    switch (id) {
      case 'GAS':
      case 'AGUA': {
        s.dados.tipo = id;
        s.dados.itens = [];
        const r = await this.bot.produtos(id);
        return this.resp(s, r.mensagem, r.botoes, r.botoes.length && (r.produtos as unknown[]).length ? 'PRODUTO' : 'MENU');
      }
      case 'NOVO': {
        s.dados.adicional = true;
        const r = this.bot.menu();
        return this.resp(s, r.mensagem, r.botoes, 'MENU');
      }
      case 'REPETIR': {
        const r = await this.bot.repetir(s.telefone!);
        const p = r.pedido as { itens: ItemPedido[]; endereco: Endereco; pagamento: Dados['pagamento'] } | undefined;
        if (!p) return this.resp(s, r.mensagem, r.botoes, 'MENU');
        s.dados.itens = p.itens;
        s.dados.endereco = p.endereco;
        s.dados.pagamento = p.pagamento;
        s.dados.total = r.total as number;
        return this.resp(s, r.mensagem, r.botoes, 'CONFIRMAR');
      }
      case 'STATUS': {
        const r = await this.bot.status(s.telefone!);
        return this.resp(s, r.mensagem, r.botoes, 'POS');
      }
      case 'CANCELAR': {
        const r = await this.bot.cancelar(s.telefone!);
        return this.resp(s, r.mensagem, r.botoes, 'POS');
      }
      case 'ATENDENTE': {
        const r = this.bot.atendente(s.telefone!);
        return { ...this.resp(s, r.mensagem, [], 'FIM', 'fim'), transferirParaHumano: true };
      }
      default:
        if (!entrada && s.etapa === 'POS') return this.inicio(s);
        if (/^(oi|ola|olá|bom dia|boa tarde|boa noite|menu|inicio|início)\b/i.test(entrada)) return this.inicio(s);
        return this.resp(s, M.naoEntendi, s.dados.botoes, s.etapa);
    }
  }

  private async escolherProduto(s: Estado, id: string | null) {
    if (!id) return this.repetirPergunta(s);
    s.dados.produto = id;
    const r = await this.bot.produtos(s.dados.tipo ?? 'GAS');
    const q = r.quantidade as { mensagem: string; botoes: Botao[] };
    return this.resp(s, q.mensagem, q.botoes, 'QUANTIDADE');
  }

  private async escolherQuantidade(s: Estado, n: number) {
    if (!n || n < 1 || !Number.isFinite(n)) return this.resp(s, M.quantidadeInvalida, s.dados.botoes, 'QUANTIDADE');
    const r = await this.bot.item(s.dados.produto!, n);
    if (!r.podeSeguir) return this.resp(s, r.mensagem, r.botoes.length ? r.botoes : [B.atendente], 'POS');
    s.dados.quantidade = n;
    if (r.perguntarVasilhame) return this.resp(s, r.mensagem, r.botoes, 'VASILHAME');
    s.dados.itens.push({ produto: s.dados.produto!, quantidade: n });
    return this.perguntarEndereco(s);
  }

  private async perguntarEndereco(s: Estado) {
    const r = await this.bot.endereco(s.telefone!);
    if (r.enderecoSalvo) return this.resp(s, r.mensagem, r.botoes, 'ENDERECO_CONFIRMA');
    return this.resp(s, r.mensagem, [], 'ENDERECO_TEXTO', 'texto');
  }

  private async receberEndereco(s: Estado, texto: string) {
    const e = I.endereco(texto);
    const faltando = [!e.rua && 'a rua', !e.numero && 'o número', !e.bairro && 'o bairro'].filter(Boolean) as string[];
    if (faltando.length) return this.resp(s, `${M.enderecoIncompleto(faltando)} Manda tudo numa linha: rua, número e bairro.`, [], 'ENDERECO_TEXTO', 'texto');
    s.dados.endereco = { rua: e.rua!, numero: e.numero!, bairro: e.bairro!, referencia: e.referencia };
    return this.perguntarPagamento(s);
  }

  private async perguntarPagamento(s: Estado) {
    const r = await this.bot.carrinho(s.dados.itens);
    s.dados.total = r.total as number;
    return this.resp(s, r.mensagem, r.botoes, 'PAGAMENTO');
  }

  private async resumoOuNome(s: Estado) {
    const r = await this.bot.resumo({ telefone: s.telefone!, itens: s.dados.itens, endereco: s.dados.endereco, pagamento: s.dados.pagamento! });
    if (r.precisaNome && !s.dados.nome) return this.resp(s, r.perguntaNome as string, [], 'NOME', 'texto');
    return this.resp(s, r.mensagem, r.botoes, 'CONFIRMAR');
  }

  private async enviar(s: Estado) {
    s.dados.envios += 1;
    const r = await this.pedidos.criar({
      // a chave muda a cada pedido confirmado nesta sessão, mas é a MESMA se o canal reenviar o clique
      chave: `${s.sessao}#${s.dados.envios}`,
      canal: s.canal,
      telefone: s.telefone!,
      nome: s.dados.nome,
      itens: s.dados.itens,
      endereco: s.dados.endereco,
      pagamento: s.dados.pagamento!,
      adicional: s.dados.adicional,
    });
    return { ...this.resp(s, r.mensagem, [B.status], 'POS'), pedido: { numero: r.pedido.numero, total: r.pedido.total, etapa: r.pedido.etapa } };
  }

  // ------------------------------------------------------------------ apoio
  private repetirPergunta(s: Estado) {
    return this.resp(s, M.naoEntendi, s.dados.botoes, s.etapa);
  }

  private botaoClicado(s: Estado, entrada: string): string | null {
    if (!entrada) return null;
    const t = entrada.trim().toLowerCase();
    const b = s.dados.botoes.find((x) => x.id.toLowerCase() === t || x.texto.toLowerCase() === t);
    if (b) return b.id;
    // número da opção: "1", "2"… (útil em canais sem botão, tipo SMS)
    if (/^\d$/.test(t) && s.etapa !== 'QUANTIDADE') return s.dados.botoes[Number(t) - 1]?.id ?? null;
    return null;
  }

  private produtoPorTexto(s: Estado, entrada: string) {
    const t = entrada.toLowerCase();
    const num = t.match(/\d+/)?.[0];
    const b = s.dados.botoes.find((x) => (num ? x.texto.includes(`${num} `) : x.texto.toLowerCase().includes(t)));
    return b?.id ?? null;
  }

  private resp(s: Estado, mensagem: string, botoes: Botao[], etapa: Etapa, esperando?: 'botao' | 'texto' | 'fim'): RespostaConversa {
    s.etapa = etapa;
    s.dados.botoes = botoes;
    const esp = esperando ?? (botoes.length ? 'botao' : 'texto');
    return { mensagem, botoes, opcoes: botoes.map((b) => b.texto), ids: botoes.map((b) => b.id), esperando: esp, etapa };
  }

  private async carregar(sessao: string): Promise<{ estado: Estado; atualizado: number } | null> {
    const { rows } = await pool.query('SELECT * FROM conversas WHERE sessao = $1', [sessao]);
    if (!rows[0]) return null;
    const r = rows[0];
    return { estado: { sessao, telefone: r.telefone, canal: r.canal, etapa: r.etapa, dados: r.dados }, atualizado: +new Date(r.atualizado_em) };
  }

  private async salvar(s: Estado) {
    await pool.query(
      `INSERT INTO conversas (sessao, telefone, canal, etapa, dados, atualizado_em) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (sessao) DO UPDATE SET telefone=EXCLUDED.telefone, etapa=EXCLUDED.etapa, dados=EXCLUDED.dados, atualizado_em=EXCLUDED.atualizado_em`,
      [s.sessao, s.telefone, s.canal, s.etapa, s.dados, this.agora()],
    );
  }
}

