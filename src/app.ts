import express from 'express';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { env } from './config/env.js';
import { errorHandler, exigirChave } from './http/errors.js';
import { rotasAdmin, rotasBot } from './http/routes.js';
import type { RevgasApi } from './revgas/index.js';
import { AdminService } from './services/admin.js';
import { BotService } from './services/bot.js';
import { ConversaService } from './services/conversa.js';
import { PedidosService } from './services/pedidos.js';

export function createApp(revgas: RevgasApi, agora?: () => Date) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const pedidos = new PedidosService(revgas, agora);
  const bot = new BotService(pedidos, agora);
  const admin = new AdminService(revgas);
  const conversa = new ConversaService(bot, pedidos, agora);

  app.get('/health', (_req, res) => {
    res.json({ ok: true, revgas: env.REVGAS_MODE, aberto: pedidos.aberto() });
  });

  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  // Simulador de chat (qualquer canal) e painel do gestor
  app.use('/', express.static(join(root, 'public'), { index: false }));
  app.get('/', (_req, res) => res.redirect('/chat.html'));

  const specPath = join(root, 'docs', 'openapi.yaml');
  if (existsSync(specPath)) {
    const spec = YAML.parse(readFileSync(specPath, 'utf8'));
    app.get('/openapi.json', (_req, res) => {
      res.json(spec);
    });
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));
  }

  app.use('/api/v1/bot', exigirChave([...env.BOT_API_KEYS, ...env.ADMIN_API_KEYS]), rotasBot(bot, pedidos, conversa));
  app.use('/api/v1/admin', exigirChave(env.ADMIN_API_KEYS), rotasAdmin(admin, pedidos));
  app.use(errorHandler);
  return { app, pedidos };
}
