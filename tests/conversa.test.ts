import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endereco, intencao, valor } from '../src/domain/interpretar.js';
import { RevgasMockClient } from '../src/revgas/mock.js';

process.env.DATABASE_URL ??= 'postgres://revgas:revgas@localhost:5432/revgas_pedidos_test';
process.env.BOT_API_KEYS = 'bot-key';
process.env.ADMIN_API_KEYS = 'admin-key';
process.env.REVGAS_MODE = 'mock';
process.env.SYNC_ENABLED = 'false';
process.env.HORARIO_FUNCIONAMENTO = '';

const { createApp } = await import('../src/app.js');
const { migrate } = await import('../src/db/migrate.js');
const { pool } = await import('../src/db/pool.js');

const { app } = createApp(new RevgasMockClient({ primeiraVenda: 980_000_000 }));
const fala = (sessao: string, entrada?: string, extra: object = {}) =>
  request(app).post('/api/v1/bot/conversa').set('x-api-key', 'bot-key').send({ sessao, entrada, ...extra }).then((r) => r.body);

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
});
afterAll(async () => {
  await pool.end();
});

describe('interpretação de texto livre (sem IA)', () => {
  it('intenção', () => {
    expect(intencao('quero um gás')).toBe('GAS');
    expect(intencao('me vê um botijão')).toBe('GAS');
    expect(intencao('2 galão de água')).toBe('AGUA');
    expect(intencao('cadê meu pedido??')).toBe('STATUS');
    expect(intencao('o de sempre')).toBe('REPETIR');
    expect(intencao('quero falar com atendente')).toBe('ATENDENTE');
    expect(intencao('bom dia')).toBeNull();
  });
  it('endereço numa linha', () => {
    expect(endereco('Rua Doutor Ernani Araújo, 2929, São João, perto da praça')).toEqual({ rua: 'Rua Doutor Ernani Araújo', numero: '2929', bairro: 'São João', referencia: 'perto da praça' });
    expect(endereco('Av Frei Serafim 1500 Centro')).toEqual({ rua: 'Av Frei Serafim', numero: '1500', bairro: 'Centro', referencia: undefined });
    expect(endereco('Rua A, nº 10 - Ininga')).toMatchObject({ rua: 'Rua A', numero: '10', bairro: 'Ininga' });
    expect(endereco('Rua sem número').numero).toBeUndefined();
  });
  it('valor do troco', () => {
    expect(valor('150')).toBe(150);
    expect(valor('R$ 200,00')).toBe(200);
    expect(valor('não precisa')).toBe(0);
  });
});

describe('conversa só com botões (como no Typebot)', () => {
  const s = 'typebot-sessao-1';
  it('pede o telefone quando o canal não manda', async () => {
    const r = await fala(s, 'oi');
    expect(r).toMatchObject({ mensagem: 'Pra começar, me passa seu WhatsApp com DDD.', esperando: 'texto' });
    const r2 = await fala(s, '123');
    expect(r2.mensagem).toMatch(/não deu certo/);
  });
  it('faz o pedido inteiro clicando', async () => {
    let r = await fala(s, '(86) 98888-1111');
    expect(r.esperando).toBe('botao');
    expect(r.ids).toEqual(['GAS', 'AGUA', 'ATENDENTE']);
    r = await fala(s, 'GAS');
    expect(r.opcoes[0]).toBe('Botijão 13 kg · R$ 125,00');
    r = await fala(s, r.ids[0]);
    expect(r.mensagem).toBe('Quantos?');
    r = await fala(s, '1');
    expect(r.ids).toEqual(['TEM_VASILHAME', 'SEM_VASILHAME']);
    r = await fala(s, 'TEM_VASILHAME');
    expect(r.esperando).toBe('texto'); // cliente novo: pede endereço
    r = await fala(s, 'Rua Doutor Ernani Araújo, 2929, São João');
    expect(r.mensagem).toBe('Deu R$ 125,00. Vai pagar como?');
    r = await fala(s, 'DINHEIRO');
    expect(r.ids).toContain('TROCO_150');
    r = await fala(s, 'TROCO_150');
    expect(r.mensagem).toBe('Qual seu nome?');
    r = await fala(s, 'Carlos Lima');
    expect(r.mensagem).toMatch(/^Confere aí:/);
    r = await fala(s, 'CONFIRMAR');
    expect(r.mensagem).toMatch(/Carlos! .*pedido nº \d+/i);
    expect(r.pedido.total).toBe(125);
    // o canal reenviou o mesmo clique: não cria outro pedido
    const dup = await fala(s, 'CONFIRMAR');
    expect(dup.pedido).toBeUndefined();
  });
});

describe('conversa só digitando (canal sem botão)', () => {
  it('entende texto livre do começo ao fim', async () => {
    const s = 'whaticket-5586977770000';
    let r = await fala(s, 'boa noite', { telefone: '5586977770000', nome: 'Pedro', canal: 'whaticket' });
    expect(r.mensagem).toMatch(/Pedro/);
    r = await fala(s, 'quero 2 galão de água');
    expect(r.etapa).toBe('PRODUTO');
    r = await fala(s, '1'); // 1ª opção
    r = await fala(s, 'duas');
    expect(r.mensagem).toMatch(/endereço/);
    r = await fala(s, 'Av Frei Serafim 1500 Centro');
    expect(r.mensagem).toBe('Deu R$ 24,00. Vai pagar como?');
    r = await fala(s, 'no pix');
    expect(r.mensagem).toMatch(/Total: R\$ 24,00/);
    r = await fala(s, 'pode mandar');
    expect(r.mensagem).toMatch(/pedido nº/i);
    r = await fala(s, 'cadê meu pedido?');
    expect(r.mensagem).toMatch(/na fila|anotado/);
  });

  it('não entendeu: repete as opções sem travar', async () => {
    const s = 'sessao-confusa';
    await fala(s, 'oi', { telefone: '86966660000' });
    const r = await fala(s, 'asdfgh');
    expect(r.mensagem).toBe('Não entendi. Escolhe uma das opções aí embaixo:');
    expect(r.ids).toEqual(['GAS', 'AGUA', 'ATENDENTE']);
  });

  it('atendente encerra a conversa e sinaliza transferência para humano', async () => {
    const s = 'sessao-humano';
    await fala(s, 'oi', { telefone: '86955550000' });
    const r = await fala(s, 'ATENDENTE');
    expect(r).toMatchObject({ esperando: 'fim', transferirParaHumano: true });
  });
});
