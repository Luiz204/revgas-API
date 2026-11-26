/**
 * Mostra o que a sua KEY da RevGás libera — SÓ LEITURA, não cria nada.
 *   PowerShell:  $env:REVGAS_API_KEY="<chave>"; npm run revgas:check
 *   bash:        REVGAS_API_KEY=<chave> npm run revgas:check
 */
import { RevgasHttpClient } from '../src/revgas/client.js';

const apiKey = process.env.REVGAS_API_KEY;
if (!apiKey) {
  console.error('Defina REVGAS_API_KEY');
  process.exit(1);
}
const base = process.env.REVGAS_BASE_URL ?? 'https://api.revgas.com/v1';
const est = Number(process.env.REVGAS_ESTABLISHMENT_ID ?? 2580);
const c = new RevgasHttpClient({ baseUrl: base, apiKey, minIntervalMs: 1100 });

const s = await c.scopes();
console.log(`KEY → Vendas:   ${s.vendas ? 'liberado' : 'SEM ACESSO'}`);
console.log(`KEY → Clientes: ${s.clientes ? 'liberado' : 'sem acesso (o backend guarda o cliente e usa a observação da venda)'}`);

const r = await fetch(`${base}/products?establishment_id=${est}&page_size=100`, { headers: { Authorization: apiKey } });
if (r.ok) {
  const j = (await r.json()) as { data: { id: number; description: string; inactive: boolean; container_id?: number }[] };
  console.log(`\nProdutos do estabelecimento ${est} (use os ids em src/db/migrations/001_init.sql):`);
  for (const p of j.data.filter((x) => !x.inactive && /GLP|AGUA|ÁGUA|VASILHAME/i.test(x.description))) {
    console.log(`  ${String(p.id).padEnd(7)} ${p.description}${p.container_id ? `  (casco: ${p.container_id})` : ''}`);
  }
}
