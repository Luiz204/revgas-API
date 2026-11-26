import { describe, expect, it } from 'vitest';
import { estaAberto, parseHorario, proximaAbertura } from '../src/domain/horario.js';
import { M, brl, sugestoesTroco as sugestoesTrocoTest } from '../src/domain/mensagens.js';
import { etapaDaVenda } from '../src/domain/status.js';

describe('linguagem do bot', () => {
  // Frases típicas de IA que o dono da RevGás não quer ver
  const PROIBIDAS = [/claro[!,]/i, /perfeito!/i, /ótima escolha/i, /ficarei feliz/i, /como posso (te )?ajudar/i, /prezad/i, /estou aqui para/i, /—/, /certamente/i, /entendo perfeitamente/i];

  const amostras = [
    M.boasVindasNovo('Boa tarde', 'Depósito RevGás', '1'),
    M.boasVindasNovo('Boa tarde', 'Depósito RevGás', '2'),
    M.boasVindasConhecido('Bom dia', 'Ana', '1'),
    M.boasVindasComUltimo('Bom dia', 'Ana', '1x Botijão 13 kg', '3'),
    M.fechado('amanhã às 7h', '(86) 3222-0000'),
    M.limiteQuantidade(5),
    M.temVasilhame(2),
    M.semVasilhame(160),
    M.pedirEndereco,
    M.troco(125),
    M.pedidoCriado('Ana', 12, '30 a 40 minutos'),
    M.status('RECEBIDO', 12, null, '', 'a')!,
    M.status('COM_ENTREGADOR', 12, 'Lucas', '', 'a')!,
    M.status('A_CAMINHO', 12, 'Lucas', '', 'b')!,
    M.status('ENTREGUE', 12, 'Lucas', '', 'a')!,
    M.naoDaPraCancelar('Lucas', '(86) 3222-0000'),
    M.atendente,
    M.erroSistema('(86) 3222-0000'),
  ];

  it.each(amostras)('"%s" não soa como IA', (frase) => {
    for (const re of PROIBIDAS) expect(frase).not.toMatch(re);
    expect(frase.length).toBeLessThan(160);
    expect((frase.match(/\p{Extended_Pictographic}/gu) ?? []).length).toBeLessThanOrEqual(1);
  });

  it('dinheiro no formato brasileiro', () => {
    expect(brl(1250.5)).toBe('R$ 1.250,50');
    expect(brl(12)).toBe('R$ 12,00');
  });

  it('sugestões de troco usam notas comuns', () => {
    expect(sugestoesTrocoTest(125).map((b) => b.id)).toEqual(['SEM_TROCO', 'TROCO_140', 'TROCO_150', 'TROCO_200']);
    expect(sugestoesTrocoTest(12).map((b) => b.id)).toEqual(['SEM_TROCO', 'TROCO_20', 'TROCO_50', 'TROCO_100']);
  });
});

describe('horário de funcionamento', () => {
  const h = parseHorario('seg-sab 07:00-20:00; dom 07:00-12:00');
  const tz = 'America/Sao_Paulo';
  it('aberto/fechado', () => {
    expect(estaAberto(h, new Date('2026-11-26T18:00:00Z'), tz)).toBe(true); // qui 15h
    expect(estaAberto(h, new Date('2026-11-27T00:30:00Z'), tz)).toBe(false); // qui 21:30
    expect(estaAberto(h, new Date('2026-11-29T16:00:00Z'), tz)).toBe(false); // dom 13h
  });
  it('próxima abertura em português', () => {
    expect(proximaAbertura(h, new Date('2026-11-27T00:30:00Z'), tz)).toBe('amanhã às 7h');
    expect(proximaAbertura(h, new Date('2026-11-26T08:00:00Z'), tz)).toBe('hoje às 7h'); // qui 5h
    expect(proximaAbertura(h, new Date('2026-11-29T16:00:00Z'), tz)).toBe('amanhã às 7h'); // dom 13h → seg
  });
  it('vazio = sempre aberto', () => {
    expect(estaAberto(parseHorario(''), new Date(), tz)).toBe(true);
  });
});

describe('status da RevGás → etapa do cliente', () => {
  const log = (id: number, status: string, user = 'Lucas', s = id) => ({ id, sale_id: 1, status, user_name: user, created_at: new Date(1_700_000_000_000 + s * 1000).toISOString() });
  it('recusado pelo entregador volta para a fila', () => {
    const e = etapaDaVenda({ id: 1, status: 'ACTIVE', total: 1, logs: [log(1, 'OPEN', 'API'), log(2, 'ACTIVE', 'API'), log(3, 'RECEIVED', 'Lucas'), log(4, 'IGNORED', 'Lucas')] });
    expect(e.etapa).toBe('RECEBIDO');
    expect(e.entregador).toBeNull();
  });
  it('outro entregador pegou depois', () => {
    const e = etapaDaVenda({ id: 1, status: 'ACTIVE', total: 1, logs: [log(1, 'OPEN'), log(3, 'RECEIVED', 'Lucas'), log(4, 'IGNORED', 'Lucas'), log(5, 'RECEIVED', 'Felipe')] });
    expect(e).toMatchObject({ etapa: 'COM_ENTREGADOR', entregador: 'Felipe' });
  });
  it('a caminho, entregue e cancelado', () => {
    expect(etapaDaVenda({ id: 1, status: 'WARNING', total: 1, logs: [log(1, 'RECEIVED'), log(2, 'WARNING')] }).etapa).toBe('A_CAMINHO');
    expect(etapaDaVenda({ id: 1, status: 'CONFIRM', total: 1, logs: [log(1, 'RECEIVED'), log(2, 'WARNING'), log(3, 'CONFIRM')] }).etapa).toBe('ENTREGUE');
    expect(etapaDaVenda({ id: 1, status: 'CANCEL', total: 1, logs: [log(1, 'OPEN'), log(2, 'CANCEL', 'API')] }).etapa).toBe('CANCELADO');
  });
});
