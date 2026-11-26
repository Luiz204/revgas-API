import 'dotenv/config';
import { z } from 'zod';

const bool = (def: 'true' | 'false') =>
  z
    .string()
    .default(def)
    .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3333),
  DATABASE_URL: z.string().min(1),

  // Chaves para chamar ESTA API: o bot (canal) e o painel/gestor usam chaves diferentes
  BOT_API_KEYS: z.string().min(1).transform(list),
  ADMIN_API_KEYS: z.string().min(1).transform(list),

  // ----- ERP RevGás -----
  REVGAS_MODE: z.enum(['mock', 'live']).default('mock'),
  REVGAS_BASE_URL: z.string().url().default('https://api.revgas.com/v1'),
  REVGAS_API_KEY: z.string().default(''),
  REVGAS_ESTABLISHMENT_ID: z.coerce.number().default(2580),
  REVGAS_BROADCAST: z.enum(['NONE', 'NEW_SALE', 'OLD_SALE']).default('NONE'),
  REVGAS_MIN_INTERVAL_MS: z.coerce.number().default(1100),
  REVGAS_OBSERVATION_PREFIX: z.string().default(''),
  // No modo mock: simula uma chave SEM acesso a clientes (como a chave da turma)
  MOCK_SEM_CLIENTES: bool('false'),
  // Onde o ERP simulado guarda as vendas: memory (dev/testes) ou db (deploy serverless)
  MOCK_STORE: z.enum(['memory', 'db']).default('memory'),
  PG_POOL_MAX: z.coerce.number().int().positive().default(10),

  // ----- Operação do depósito -----
  NOME_DEPOSITO: z.string().default('Depósito RevGás'),
  TELEFONE_DEPOSITO: z.string().default('(86) 3000-0000'),
  CIDADE_PADRAO: z.string().default('Teresina'),
  UF_PADRAO: z.string().default('Piauí'),
  // Ex.: "seg-sab 07:00-20:00; dom 07:00-12:00". Vazio = sempre aberto.
  HORARIO_FUNCIONAMENTO: z.string().default(''),
  PRAZO_ENTREGA: z.string().default('30 a 40 minutos'),
  MAX_UNIDADES_POR_ITEM: z.coerce.number().int().positive().default(5),
  TIMEZONE: z.string().default('America/Sao_Paulo'),

  // Sincronização de status com a RevGás (sem webhook de vendas)
  SYNC_ENABLED: bool('true'),
  SYNC_INTERVAL_MS: z.coerce.number().default(30_000),
});

function list(s: string) {
  return s
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Variáveis de ambiente inválidas:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const env = parsed.data;

if (env.REVGAS_MODE === 'live' && !env.REVGAS_API_KEY) {
  console.error('REVGAS_MODE=live exige REVGAS_API_KEY');
  process.exit(1);
}
