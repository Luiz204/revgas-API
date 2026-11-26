import { createApp } from './app.js';
import { env } from './config/env.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { createRevgasClient } from './revgas/index.js';

async function main() {
  const applied = await migrate();
  if (applied.length) console.log(`Migrações aplicadas: ${applied.join(', ')}`);

  const revgas = createRevgasClient();
  const { app, pedidos } = createApp(revgas);
  const server = app.listen(env.PORT, async () => {
    console.log(`RevGás Pedidos API em http://localhost:${env.PORT}`);
    console.log(`  chat (simulador): http://localhost:${env.PORT}/chat.html`);
    console.log(`  painel:           http://localhost:${env.PORT}/painel.html`);
    console.log(`  docs:             http://localhost:${env.PORT}/docs`);
    try {
      const s = await revgas.scopes();
      console.log(`  RevGás ${env.REVGAS_MODE}: chave com acesso a vendas=${s.vendas} clientes=${s.clientes}`);
    } catch (e) {
      console.warn('  Não consegui consultar a RevGás:', e instanceof Error ? e.message : e);
    }
  });

  // A RevGás não tem webhook de vendas: de tempos em tempos buscamos o status dos pedidos abertos.
  let timer: NodeJS.Timeout | undefined;
  if (env.SYNC_ENABLED) {
    let rodando = false;
    timer = setInterval(async () => {
      if (rodando) return;
      rodando = true;
      try {
        await pedidos.sincronizarAbertos();
      } catch (e) {
        console.error('[sync]', e);
      } finally {
        rodando = false;
      }
    }, env.SYNC_INTERVAL_MS);
  }

  const parar = () => {
    clearInterval(timer);
    server.close(() => pool.end().then(() => process.exit(0)));
  };
  process.on('SIGINT', parar);
  process.on('SIGTERM', parar);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
