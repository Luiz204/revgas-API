// Entrada da Vercel (função serverless). O código compilado fica em dist/ (npm run build).
import { createApp } from '../dist/app.js';
import { migrate } from '../dist/db/migrate.js';
import { createRevgasClient } from '../dist/revgas/index.js';

const pronto = migrate(); // aplica migrações pendentes no primeiro acesso (com trava no banco)
const { app } = createApp(createRevgasClient());

export default async function handler(req, res) {
  await pronto;
  return app(req, res);
}
