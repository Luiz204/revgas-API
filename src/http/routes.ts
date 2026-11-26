import { Router } from 'express';
import { z } from 'zod';
import type { AdminService } from '../services/admin.js';
import type { BotService } from '../services/bot.js';
import type { ConversaService } from '../services/conversa.js';
import type { PedidosService } from '../services/pedidos.js';
import { naoEncontrado } from './errors.js';

const telefone = z.string().min(8).max(25);
const endereco = z.object({
  rua: z.string().trim().min(1).max(120),
  numero: z.string().trim().min(1).max(20),
  bairro: z.string().trim().min(1).max(80),
  cidade: z.string().trim().max(80).optional(),
  uf: z.string().trim().max(40).optional(),
  complemento: z.string().trim().max(80).optional().nullable(),
  referencia: z.string().trim().max(120).optional().nullable(),
});
const item = z.object({
  produto: z.string().min(1).max(20),
  quantidade: z.coerce.number().int().min(1).max(50),
  temVasilhame: z.boolean().optional(),
});
const pagamento = z.object({
  forma: z.enum(['PIX', 'DINHEIRO', 'DEBITO', 'CREDITO']),
  trocoPara: z.coerce.number().positive().optional(),
});
const pedidoBase = z.object({
  telefone,
  nome: z.string().trim().max(80).optional(),
  itens: z.array(item).min(1).max(5),
  endereco: endereco.optional(),
  pagamento,
});

/** Rotas do CANAL (bot): cada resposta traz `mensagem` + `botoes`. */
export function rotasBot(bot: BotService, pedidos: PedidosService, conversa: ConversaService) {
  const r = Router();

  /**
   * Motor de conversa: o canal só repassa o que o cliente clicou/digitou.
   * Usado pelo Typebot, Whaticket/n8n e pelo simulador.
   */
  r.post('/conversa', async (req, res) => {
    const b = z
      .object({
        sessao: z.string().trim().min(4).max(120),
        telefone: z.string().trim().max(25).optional(),
        nome: z.string().trim().max(80).optional(),
        canal: z.string().trim().max(20).optional(),
        entrada: z.union([z.string(), z.number()]).optional().transform((v) => (v === undefined ? '' : String(v)).slice(0, 300)),
      })
      .parse(req.body);
    // Typebot manda variável vazia como "{{Telefone}}" quando não foi preenchida
    const limpo = (v?: string) => (v && !/^\{\{.*\}\}$/.test(v) ? v : undefined);
    res.json(await conversa.mensagem({ ...b, telefone: limpo(b.telefone), nome: limpo(b.nome), entrada: limpo(b.entrada) ?? '' }));
  });

  r.post('/inicio', async (req, res) => {
    const b = z.object({ telefone, nome: z.string().trim().max(80).optional() }).parse(req.body);
    res.json(await bot.inicio(b.telefone, b.nome));
  });

  r.get('/menu', (_req, res) => {
    res.json(bot.menu());
  });

  r.get('/produtos', async (req, res) => {
    const { tipo } = z.object({ tipo: z.enum(['GAS', 'AGUA']) }).parse(req.query);
    res.json(await bot.produtos(tipo));
  });

  r.post('/item', async (req, res) => {
    const b = z.object({ produto: z.string(), quantidade: z.coerce.number().int().min(1).max(50) }).parse(req.body);
    res.json(await bot.item(b.produto, b.quantidade));
  });

  r.get('/endereco', async (req, res) => {
    const { telefone: t } = z.object({ telefone }).parse(req.query);
    res.json(await bot.endereco(t));
  });

  r.post('/carrinho', async (req, res) => {
    const b = z.object({ itens: z.array(item).min(1).max(5) }).parse(req.body);
    res.json(await bot.carrinho(b.itens));
  });

  r.post('/resumo', async (req, res) => {
    res.json(await bot.resumo(pedidoBase.parse(req.body)));
  });

  r.post('/repetir', async (req, res) => {
    const b = z.object({ telefone }).parse(req.body);
    res.json(await bot.repetir(b.telefone));
  });

  /**
   * Cria o pedido (e a venda na RevGás).
   * `chave` (ou header Idempotency-Key): identifica o clique. Repetir a mesma chave devolve o mesmo pedido.
   */
  r.post('/pedidos', async (req, res) => {
    const b = pedidoBase
      .extend({
        chave: z.string().min(6).max(120).optional(),
        canal: z.string().trim().toUpperCase().max(20).optional(),
        observacao: z.string().trim().max(200).optional(),
        adicional: z.boolean().optional(),
      })
      .parse(req.body);
    const chave = b.chave ?? req.header('idempotency-key');
    if (!chave) {
      res.status(400).json({ erro: 'CHAVE_OBRIGATORIA', mensagem: 'Envie `chave` ou o header Idempotency-Key (ex.: id da sessão do bot).' });
      return;
    }
    const r2 = await pedidos.criar({ ...b, chave });
    res.status(r2.jaExistia ? 200 : 201).json({
      mensagem: r2.mensagem,
      botoes: [{ id: 'STATUS', texto: '🛵 Cadê meu pedido?' }],
      jaExistia: r2.jaExistia,
      pedido: {
        id: r2.pedido.id,
        numero: r2.pedido.numero,
        etapa: r2.pedido.etapa,
        total: r2.pedido.total,
        revgasSaleId: r2.pedido.revgas_sale_id,
      },
    });
  });

  r.get('/status', async (req, res) => {
    const { telefone: t } = z.object({ telefone }).parse(req.query);
    res.json(await bot.status(t));
  });

  r.post('/cancelar', async (req, res) => {
    const b = z.object({ telefone }).parse(req.body);
    res.json(await bot.cancelar(b.telefone));
  });

  r.post('/atendente', async (req, res) => {
    const b = z.object({ telefone }).parse(req.body);
    res.json(bot.atendente(b.telefone));
  });

  return r;
}

/** Rotas do GESTOR (painel). */
export function rotasAdmin(admin: AdminService, pedidos: PedidosService) {
  const r = Router();

  r.get('/pedidos', async (req, res) => {
    const q = z
      .object({
        etapa: z.string().optional(),
        de: z.coerce.date().optional(),
        ate: z.coerce.date().optional(),
        telefone: z.string().optional(),
        limite: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    res.json(await admin.listarPedidos(q));
  });

  r.get('/pedidos/:id', async (req, res) => {
    const p = await pedidos.detalhe(req.params.id);
    if (!p) throw naoEncontrado('Pedido');
    res.json(p);
  });

  r.post('/pedidos/:id/sincronizar', async (req, res) => {
    res.json(await pedidos.sincronizar(req.params.id));
  });

  r.post('/pedidos/:id/cancelar', async (req, res) => {
    res.json(await pedidos.cancelar(req.params.id));
  });

  r.post('/sincronizar', async (_req, res) => {
    res.json(await pedidos.sincronizarAbertos());
  });

  r.get('/resumo', async (req, res) => {
    const q = z.object({ de: z.coerce.date().optional(), ate: z.coerce.date().optional() }).parse(req.query);
    res.json(await admin.resumo(q.de, q.ate));
  });

  r.get('/produtos', async (_req, res) => {
    res.json(await admin.produtos());
  });

  r.put('/produtos/:id', async (req, res) => {
    const b = z
      .object({
        preco: z.number().positive().optional(),
        preco_vasilhame: z.number().positive().nullable().optional(),
        ativo: z.boolean().optional(),
        nome: z.string().trim().min(1).max(60).optional(),
        descricao: z.string().trim().max(80).optional(),
      })
      .parse(req.body);
    res.json(await admin.atualizarProduto(req.params.id, b));
  });

  r.get('/integracao', async (_req, res) => {
    res.json(await admin.integracao());
  });

  return r;
}
