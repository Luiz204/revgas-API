import { env } from '../config/env.js';
import { RevgasHttpClient, type RevgasApi } from './client.js';
import { RevgasMockClient } from './mock.js';
import { PgMockStore } from './mock-db.js';

export function createRevgasClient(): RevgasApi {
  if (env.REVGAS_MODE === 'live') {
    return new RevgasHttpClient({
      baseUrl: env.REVGAS_BASE_URL,
      apiKey: env.REVGAS_API_KEY,
      minIntervalMs: env.REVGAS_MIN_INTERVAL_MS,
    });
  }
  return new RevgasMockClient({ semClientes: env.MOCK_SEM_CLIENTES, store: env.MOCK_STORE === 'db' ? new PgMockStore() : undefined });
}

export * from './client.js';
export * from './types.js';
