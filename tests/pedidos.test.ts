import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RevgasApi } from '../src/revgas/client.js';
import { RevgasError } from '../src/revgas/client.js';
import { RevgasMockClient } from '../src/revgas/mock.js';

process.env.DATABASE_URL ??= 'postgres://revgas:revgas@localhost:5432/revgas_pedidos_test';
process.env.BOT_API_KEYS = 'bot-key';
process.env.ADMIN_API_KEYS = 'admin-key';
process.env.REVGAS_MODE = 'mock';
process.env.SYNC_ENABLED = 'false';
process.env.HORARIO_FUNCIONAMENTO = 'seg-sab 07:00-20:00';
process.env.TELEFONE_DEPOSITO = '(86) 3222-0000';

const { createApp } = await import('../src/app.js');
const { migrate } = await import('../src/db/migrate.js');
const { pool } = await import('../src/db/pool.js');

// Relógio controlado: quinta-feira 26/11/2026 15:00 em Teresina (18:00 UTC)
let agora = new Date('2026-11-26T18:00:00Z');
const relogio = () => agora;

let mock = new RevgasMockClient({ now: () => agora.getTime() });
let falha: Error | null = null;
const revgas: RevgasApi = {
  scopes: () => mock.scopes(),
  createSale: (b) => {
    if (falha) {
      const e = falha;
      falha = null;
      return Promise.reject(e);
    }
    return mock.createSale(b);
  },
  getSale: (id) => mock.getSale(id),
  cancelSale: (id) => mock.cancelSale(id),
  findCustomerByPhone: (p) => mock.findCustomerByPhone(p),
  createCustomer: (b) => mock.createCustomer(b),
};
const { app } = createApp(revgas, relogio);

const bot = {
  get: (u: string) => request(app).get(`/api/v1/bot${u}`).set('x-api-key', 'bot-key'),
  post: (u: string, b: object = {}) => request(app).post(`/api/v1/bot${u}`).set('x-api-key', 'bot-key').send(b),
};
const admin = {
  get: (u: string) => request(app).get(`/api/v1/admin${u}`).set('x-api-key', 'admin-key'),
  post: (u: string, b: object = {}) => request(app).post(`/api/v1/admin${u}`).set('x-api-key', 'admin-key').send(b),
};

const END = { rua: 'Rua Doutor Ernani Araújo', numero: '2929', bairro: 'São João' };
let seq = 0;
const chave = () => `sessao-teste-${++seq}`;
const avancar = (seg: number) => (agora = new Date(agora.getTime() + seg * 1000));

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate();
});
beforeEach(() => {
  agora = new Date('2026-11-26T18:00:00Z');
});
afterAll(async () => {
  await pool.end();
});

describe('segurança', () => {
  it('bot sem chave → 401; bot não acessa rotas do gestor', async () => {
    expect((await request(app).post('/api/v1/bot/inicio').send({ telefone: '86999990001' })).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/pedidos').set('x-api-key', 'bot-key')).status).toBe(401);
  });
});

describe('cliente novo pedindo gás (chave com acesso a clientes)', () => {
  const tel = '(86) 99999-0001';
  let pedidoId: string;

  it('início: saudação de depósito e botões gás/água', async () => {
    const r = await bot.post('/inicio', { telefone: tel });
    expect(r.status).toBe(200);
    expect(r.body.mensagem).toMatch(/^Boa tarde!/);
    expect(r.body.botoes.map((b: { id: string }) => b.id)).toEqual(['GAS', 'AGUA', 'ATENDENTE']);
    expect(r.body.cliente.telefone).toBe('86999990001');
  });

  it('produtos de gás vêm com preço nos botões', async () => {
    const r = await bot.get('/produtos?tipo=GAS');
    expect(r.body.botoes[0]).toEqual({ id: 'P13', texto: 'Botijão 13 kg · R$ 125,00' });
  });

  it('gás pergunta se tem o botijão vazio; sem casco, o casco entra no total', async () => {
    const i = await bot.post('/item', { produto: 'P13', quantidade: 1 });
    expect(i.body.perguntarVasilhame).toBe(true);
    const c = await bot.post('/carrinho', { itens: [{ produto: 'P13', quantidade: 1, temVasilhame: false }] });
    expect(c.body.total).toBe(285);
    expect(c.body.itens.map((x: { descricao: string }) => x.descricao)).toEqual(['Botijão 13 kg', 'Casco 13 kg']);
    expect(c.body.troco.botoes.map((b: { id: string }) => b.id)).toEqual(['SEM_TROCO', 'TROCO_300', 'TROCO_400']);
  });

  it('sem endereço salvo, o resumo pede o endereço', async () => {
    const r = await bot.post('/resumo', { telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], pagamento: { forma: 'PIX' } });
    expect(r.status).toBe(422);
    expect(r.body.erro).toBe('ENDERECO_OBRIGATORIO');
    expect(r.body.mensagem).toMatch(/rua, número e bairro/);
  });

  it('resumo confere tudo e avisa que falta o nome', async () => {
    const r = await bot.post('/resumo', {
      telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'DINHEIRO', trocoPara: 150 },
    });
    expect(r.body.mensagem).toBe('Confere aí:\n1x Botijão 13 kg: R$ 125,00\nTotal: R$ 125,00\nEntrega: Rua Doutor Ernani Araújo, 2929 - São João\nPagamento: dinheiro, troco pra R$ 150,00');
    expect(r.body.precisaNome).toBe(true);
  });

  it('troco menor que o total é recusado com mensagem clara', async () => {
    const r = await bot.post('/resumo', { telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'DINHEIRO', trocoPara: 100 } });
    expect(r.status).toBe(422);
    expect(r.body.mensagem).toBe('O troco tem que ser pra um valor maior que R$ 125,00.');
  });

  it('cria o pedido: cliente cadastrado no ERP e venda com customer_id', async () => {
    const k = chave();
    const r = await bot.post('/pedidos', {
      chave: k, telefone: tel, nome: 'ana souza', itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'DINHEIRO', trocoPara: 150 },
    });
    expect(r.status).toBe(201);
    expect(r.body.mensagem).toMatch(/^(Fechado|Pronto), Ana! .*pedido nº 1.*30 a 40 minutos/);
    expect(r.body.pedido.revgasSaleId).toBeGreaterThan(0);
    pedidoId = r.body.pedido.id;
    const d = await admin.get(`/pedidos/${pedidoId}`);
    expect(d.body.cliente.revgas_customer_id).toBeGreaterThan(0);
    expect(d.body.etapa).toBe('RECEBIDO');

    // mesmo clique de novo (mesma chave) → mesmo pedido, nada duplicado
    const r2 = await bot.post('/pedidos', {
      chave: k, telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'PIX' },
    });
    expect(r2.status).toBe(200);
    expect(r2.body.jaExistia).toBe(true);
    expect(r2.body.pedido.id).toBe(pedidoId);
  });

  it('não deixa abrir outro pedido sem querer; com "Pedir mais" deixa', async () => {
    const r = await bot.post('/pedidos', { chave: chave(), telefone: tel, itens: [{ produto: 'AGUA20', quantidade: 2 }], pagamento: { forma: 'PIX' } });
    expect(r.status).toBe(409);
    expect(r.body.erro).toBe('PEDIDO_EM_ANDAMENTO');
    expect(r.body.mensagem).toMatch(/Quer pedir mais alguma coisa\?$/);
  });

  it('acompanha a entrega com a linguagem do cliente', async () => {
    let s = await bot.get(`/status?telefone=${encodeURIComponent(tel)}`);
    expect(s.body.pedido.etapa).toBe('RECEBIDO');
    expect(s.body.botoes.map((b: { id: string }) => b.id)).toContain('CANCELAR');

    avancar(10);
    s = await bot.get(`/status?telefone=86999990001`);
    expect(s.body.pedido.etapa).toBe('COM_ENTREGADOR');
    expect(s.body.mensagem).toMatch(/pegou seu pedido nº 1/);
    expect(s.body.botoes.map((b: { id: string }) => b.id)).not.toContain('CANCELAR');

    // com entregador já não cancela pelo bot
    const c = await bot.post('/cancelar', { telefone: tel });
    expect(c.status).toBe(409);
    expect(c.body.mensagem).toMatch(/não dá pra cancelar por aqui\. Liga pra gente: \(86\) 3222-0000\.$/);

    avancar(10);
    s = await bot.get(`/status?telefone=86999990001`);
    expect(s.body.pedido.etapa).toBe('A_CAMINHO');

    avancar(20);
    await admin.post(`/pedidos/${pedidoId}/sincronizar`);
    s = await bot.get(`/status?telefone=86999990001`);
    expect(s.body.mensagem).toBe('Você não tem pedido em andamento.');
    const d = await admin.get(`/pedidos/${pedidoId}`);
    expect(d.body.etapa).toBe('ENTREGUE');
    expect(d.body.entregue_em).not.toBeNull();
  });

  it('volta outro dia: chamado pelo nome e com "o de sempre"', async () => {
    agora = new Date('2026-11-27T12:00:00Z'); // 9h em Teresina
    const r = await bot.post('/inicio', { telefone: '5586999990001' });
    expect(r.body.mensagem).toMatch(/Ana/);
    expect(r.body.mensagem).toMatch(/1x Botijão 13 kg/);
    expect(r.body.botoes[0].id).toBe('REPETIR');

    const rep = await bot.post('/repetir', { telefone: '86999990001' });
    expect(rep.body.mensagem).toMatch(/Entrega: Rua Doutor Ernani Araújo, 2929 - São João/);
    expect(rep.body.mensagem).toMatch(/dinheiro, troco pra R\$ 150,00/);
    const p = await bot.post('/pedidos', { chave: chave(), telefone: '86999990001', ...rep.body.pedido });
    expect(p.status).toBe(201);
    expect(p.body.pedido.total).toBe(125);
  });
});

describe('regras do depósito', () => {
  it('fora do horário não cria pedido e diz quando abre', async () => {
    agora = new Date('2026-11-27T00:30:00Z'); // quinta 21:30 em Teresina
    const i = await bot.post('/inicio', { telefone: '86988887777' });
    expect(i.body.mensagem).toBe('Agora a gente tá fechado, abre amanhã às 7h. Se for urgente, liga: (86) 3222-0000.');
    const r = await bot.post('/pedidos', { chave: chave(), telefone: '86988887777', itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'PIX' } });
    expect(r.status).toBe(409);
    expect(r.body.erro).toBe('FECHADO');
  });

  it('limite de unidades por item', async () => {
    const r = await bot.post('/carrinho', { itens: [{ produto: 'P13', quantidade: 9 }] });
    expect(r.status).toBe(422);
    expect(r.body.erro).toBe('QUANTIDADE_ACIMA_DO_LIMITE');
  });

  it('cancelamento antes do entregador pegar', async () => {
    const tel = '86977776666';
    await bot.post('/pedidos', { chave: chave(), telefone: tel, nome: 'Marcos', itens: [{ produto: 'AGUA20', quantidade: 2 }], endereco: END, pagamento: { forma: 'PIX' } });
    const c = await bot.post('/cancelar', { telefone: tel });
    expect(c.status).toBe(200);
    expect(c.body.mensagem).toMatch(/^Cancelei o pedido nº \d+\./);
  });

  it('ERP recusou (4xx): pedido FALHOU e o cliente pode tentar de novo', async () => {
    const tel = '86966665555';
    falha = new RevgasError('RevGás POST /sales: Request error', 422, { message: 'Request error' });
    const r = await bot.post('/pedidos', { chave: chave(), telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'PIX' } });
    expect(r.status).toBe(502);
    expect(r.body.mensagem).toMatch(/Liga pra gente/);
    const r2 = await bot.post('/pedidos', { chave: chave(), telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], pagamento: { forma: 'PIX' } });
    expect(r2.status).toBe(201);
  });

  it('ERP não respondeu (timeout): pedido fica em VERIFICAR e bloqueia novo pedido (evita venda dobrada)', async () => {
    const tel = '86955554444';
    falha = new Error('fetch failed');
    const r = await bot.post('/pedidos', { chave: chave(), telefone: tel, itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'PIX' } });
    expect(r.status).toBe(504);
    const r2 = await bot.post('/pedidos', { chave: chave(), telefone: tel, adicional: true, itens: [{ produto: 'P13', quantidade: 1 }], pagamento: { forma: 'PIX' } });
    expect(r2.status).toBe(409);
    expect(r2.body.mensagem).toMatch(/pode ter entrado/);
  });
});

describe('chave SÓ de vendas (sem acesso a clientes, como a da turma)', () => {
  it('o atendimento funciona igual: cliente fica na base da API e vai na observação', async () => {
    const antes = mock;
    mock = new RevgasMockClient({ semClientes: true, now: () => agora.getTime(), primeiraVenda: 950_000_000 });
    try {
      const integ = await admin.get('/integracao');
      expect(integ.body.chave).toEqual({ vendas: true, clientes: false });
      const r = await bot.post('/pedidos', { chave: chave(), telefone: '86944443333', nome: 'Júlia', itens: [{ produto: 'P13', quantidade: 1 }], endereco: END, pagamento: { forma: 'PIX' } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const d = await admin.get(`/pedidos/${r.body.pedido.id}`);
      expect(d.body.cliente.revgas_customer_id).toBeNull();
      const venda = await mock.getSale(r.body.pedido.revgasSaleId);
      expect(venda.observation).toMatch(/Cliente: Júlia \| Tel: 86944443333/);
      expect(venda.customer_id).toBeNull();
    } finally {
      mock = antes;
    }
  });
});

describe('painel do gestor', () => {
  it('resumo do dia', async () => {
    agora = new Date();
    const r = await admin.get('/resumo?de=2026-11-01T00:00:00Z&ate=2026-12-31T00:00:00Z');
    expect(r.status).toBe(200);
    expect(r.body.pedidos).toBeGreaterThanOrEqual(6);
    expect(r.body.entregues).toBe(1);
    expect(r.body.com_problema).toBe(2);
    expect(r.body.por_produto[0].descricao).toBe('Botijão 13 kg');
  });

  it('altera preço e o bot já usa o novo', async () => {
    await request(app).put('/api/v1/admin/produtos/AGUA20').set('x-api-key', 'admin-key').send({ preco: 14 }).expect(200);
    const p = await bot.get('/produtos?tipo=AGUA');
    expect(p.body.botoes[0].texto).toBe('Água 20 L · R$ 14,00');
  });
});
