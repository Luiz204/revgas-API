/**
 * TODAS as frases que o cliente lê ficam aqui, em um só lugar.
 *
 * Regra da casa: o bot fala como o atendente do depósito, não como uma IA.
 *  - frase curta, "você", "pra", "tá", "já já"; nada de "Claro!", "Perfeito!",
 *    "Ótima escolha!", "Ficarei feliz em ajudar", "Como posso te ajudar hoje?"
 *  - no máximo um emoji por mensagem (e de preferência nos botões)
 *  - sempre com o número que importa: preço, total, número do pedido, prazo
 *  - algumas frases têm variações, escolhidas pelo telefone/pedido, pra não soar repetido
 *
 * Veja docs/linguagem.md para o guia completo.
 */
import type { Etapa } from './status.js';

export const brl = (n: number) =>
  'R$ ' + n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');

export const primeiroNome = (nome?: string | null) => {
  const n = (nome ?? '').trim().split(/\s+/)[0] ?? '';
  return n ? n.charAt(0).toUpperCase() + n.slice(1).toLowerCase() : '';
};

/** Escolha estável de variação: o mesmo cliente/pedido recebe sempre a mesma frase. */
export function variar<T>(opcoes: T[], semente: string | number): T {
  const s = String(semente);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return opcoes[h % opcoes.length];
}

export function saudacao(hora: number) {
  if (hora < 12) return 'Bom dia';
  if (hora < 18) return 'Boa tarde';
  return 'Boa noite';
}

export interface ItemResumo {
  descricao: string;
  quantidade: number;
  precoUnitario: number;
}

export interface EnderecoTexto {
  rua: string;
  numero: string;
  bairro: string;
  complemento?: string | null;
  referencia?: string | null;
}

export const enderecoCurto = (e: EnderecoTexto) =>
  `${e.rua}, ${e.numero}${e.complemento ? ` (${e.complemento})` : ''} - ${e.bairro}${e.referencia ? `, ${e.referencia.charAt(0).toLowerCase()}${e.referencia.slice(1)}` : ''}`;

const PAGAMENTO_TEXTO: Record<string, string> = {
  PIX: 'Pix',
  DINHEIRO: 'dinheiro',
  DEBITO: 'cartão de débito (o entregador leva a maquininha)',
  CREDITO: 'cartão de crédito (o entregador leva a maquininha)',
};
export const pagamentoTexto = (p: string, troco?: number | null) =>
  p === 'DINHEIRO' ? (troco ? `dinheiro, troco pra ${brl(troco)}` : 'dinheiro, sem troco') : PAGAMENTO_TEXTO[p] ?? p;

export const itensTexto = (itens: ItemResumo[]) =>
  itens.map((i) => `${i.quantidade}x ${i.descricao}`).join(' + ');

export const M = {
  // ---------------- início ----------------
  boasVindasNovo: (s: string, deposito: string, semente: string) =>
    variar(
      [
        `${s}! Aqui é do ${deposito}. Vai querer gás ou água?`,
        `${s}! ${deposito} na área. É gás ou água hoje?`,
      ],
      semente,
    ),

  boasVindasConhecido: (s: string, nome: string, semente: string) =>
    variar([`${s}, ${nome}! Vai querer o quê hoje?`, `Opa, ${s.toLowerCase()}, ${nome}! É gás ou água hoje?`], semente),

  boasVindasComUltimo: (s: string, nome: string, ultimo: string, semente: string) =>
    variar(
      [
        `${s}, ${nome}! Vai ser o de sempre? (${ultimo})`,
        `Opa, ${nome}! Manda o mesmo da última vez? (${ultimo})`,
      ],
      semente,
    ),

  boasVindasComAberto: (s: string, nome: string, status: string) =>
    `${s}${nome ? `, ${nome}` : ''}! ${status}`,

  fechado: (abre: string | null, telefone: string) =>
    `Agora a gente tá fechado${abre ? `, abre ${abre}` : ''}. Se for urgente, liga: ${telefone}.`,

  // ---------------- escolha ----------------
  escolherGas: 'Qual botijão?',
  escolherAgua: 'Qual água?',
  quantidade: 'Quantos?',
  menu: 'Vai querer gás ou água?',
  outroEndereco: 'Manda o endereço então: rua, número e bairro.',
  limiteQuantidade: (max: number) => `Pelo bot dá pra pedir até ${max} de cada. Pra mais que isso, fala com o atendente que a gente vê certinho.`,
  temVasilhame: (n: number) => (n > 1 ? `Tem os ${n} botijões vazios pra trocar?` : 'Tem o botijão vazio pra trocar?'),
  semVasilhame: (preco: number) => `Sem problema, o casco vai junto: mais ${brl(preco)} cada.`,

  // ---------------- endereço ----------------
  confirmarEndereco: (e: EnderecoTexto) => `Levo em ${enderecoCurto(e)}?`,
  pedirEndereco: 'Me passa o endereço: rua, número e bairro. Se tiver um ponto de referência, ajuda o entregador.',
  enderecoIncompleto: (faltando: string[]) => `Faltou ${faltando.join(' e ')} no endereço.`,

  // ---------------- pagamento ----------------
  pagamento: 'Vai pagar como?',
  cartao: 'Débito ou crédito? O entregador leva a maquininha.',
  troco: (total: number) => `Precisa de troco? O total deu ${brl(total)}.`,
  trocoInvalido: (total: number) => `O troco tem que ser pra um valor maior que ${brl(total)}.`,

  // ---------------- resumo / confirmação ----------------
  resumo: (p: { itens: ItemResumo[]; total: number; endereco: EnderecoTexto; pagamento: string; troco?: number | null }) =>
    [
      'Confere aí:',
      ...p.itens.map((i) => `${i.quantidade}x ${i.descricao}: ${brl(i.quantidade * i.precoUnitario)}`),
      `Total: ${brl(p.total)}`,
      `Entrega: ${enderecoCurto(p.endereco)}`,
      `Pagamento: ${pagamentoTexto(p.pagamento, p.troco)}`,
    ].join('\n'),

  pedidoCriado: (nome: string, numero: number, prazo: string) =>
    variar(
      [
        `Fechado${nome ? `, ${nome}` : ''}! Pedido nº ${numero} anotado. Chega em uns ${prazo}.`,
        `Pronto${nome ? `, ${nome}` : ''}! Anotei o pedido nº ${numero}. Em uns ${prazo} tá aí.`,
      ],
      numero,
    ),

  // ---------------- acompanhamento ----------------
  status: (etapa: Etapa, numero: number, entregador: string | null, prazo: string, semente: string) => {
    const ent = entregador ?? 'O entregador';
    switch (etapa) {
      case 'RECEBIDO':
        return variar([`Seu pedido nº ${numero} tá anotado, já já sai.`, `Pedido nº ${numero} na fila, o entregador já vai pegar.`], semente);
      case 'COM_ENTREGADOR':
        return `${ent} pegou seu pedido nº ${numero} e já tá saindo.`;
      case 'A_CAMINHO':
        return variar([`${ent} tá a caminho com seu pedido.`, `Seu pedido saiu! ${ent} tá indo aí.`], semente);
      case 'ENTREGUE':
        return `Pedido nº ${numero} entregue. Valeu pela preferência!`;
      case 'CANCELADO':
        return `O pedido nº ${numero} foi cancelado.`;
      case 'VERIFICAR':
        return `Tô confirmando seu pedido com o pessoal aqui. Já te aviso.`;
      case 'FALHOU':
        return `Seu pedido não entrou no sistema. Pode pedir de novo?`;
    }
    void prazo;
  },
  semPedido: 'Você não tem pedido em andamento.',
  jaTemPedido: (status: string) => `${status} Quer pedir mais alguma coisa?`,

  // ---------------- cancelamento ----------------
  cancelado: (numero: number) => `Cancelei o pedido nº ${numero}. Se precisar, é só chamar.`,
  naoDaPraCancelar: (entregador: string | null, telefone: string) =>
    `${entregador ?? 'O entregador'} já tá com seu pedido, aí não dá pra cancelar por aqui. Liga pra gente: ${telefone}.`,

  // ---------------- conversa por texto ----------------
  pedirTelefone: 'Pra começar, me passa seu WhatsApp com DDD.',
  telefoneInvalido: 'Esse número não deu certo. Manda com DDD, tipo 86 99999-0000.',
  naoEntendi: 'Não entendi. Escolhe uma das opções aí embaixo:',
  quantidadeInvalida: 'Manda só o número, tipo 1 ou 2.',
  trocoTexto: 'Manda o valor que você vai pagar, tipo 150. Se não precisar de troco, manda "não".',
  ateMais: 'Precisando, é só chamar.',

  // ---------------- outros ----------------
  atendente: 'Beleza, vou chamar alguém daqui. Só um instante.',
  pedirNome: 'Qual seu nome?',
  erroSistema: (telefone: string) => `Deu um problema pra registrar seu pedido. Liga pra gente que a gente anota: ${telefone}.`,
  pedidoEmVerificacao: (telefone: string) =>
    `O sistema demorou pra responder e seu pedido pode ter entrado. Tô conferindo com o pessoal. Se tiver pressa, liga: ${telefone}.`,
};

/** Botões que qualquer canal pode desenhar (WhatsApp, Telegram, Typebot, site…). */
export interface Botao {
  id: string;
  texto: string;
}
export const B = {
  gas: { id: 'GAS', texto: '🔥 Gás' },
  agua: { id: 'AGUA', texto: '💧 Água' },
  repetir: (resumo: string) => ({ id: 'REPETIR', texto: `🔁 O de sempre (${resumo})` }),
  status: { id: 'STATUS', texto: '🛵 Cadê meu pedido?' },
  cancelar: { id: 'CANCELAR', texto: 'Cancelar pedido' },
  atendente: { id: 'ATENDENTE', texto: 'Falar com atendente' },
  maisAlgo: { id: 'NOVO', texto: 'Pedir mais' },
  sim: (texto = 'Isso mesmo') => ({ id: 'SIM', texto }),
  nao: (texto: string) => ({ id: 'NAO', texto }),
  confirmar: { id: 'CONFIRMAR', texto: '✅ Pode mandar' },
  mudar: { id: 'MUDAR', texto: 'Mudar algo' },
};

/** Sugestões de troco com notas comuns (20, 50, 100, 200). */
export function sugestoesTroco(total: number): Botao[] {
  const opcoes = new Set<number>();
  for (const nota of [20, 50, 100, 200]) {
    const v = Math.ceil((total + 0.01) / nota) * nota;
    if (v > total) opcoes.add(v);
  }
  const lista = [...opcoes].sort((a, b) => a - b).slice(0, 3);
  return [{ id: 'SEM_TROCO', texto: 'Não precisa' }, ...lista.map((v) => ({ id: `TROCO_${v}`, texto: `Troco pra ${brl(v)}` }))];
}

