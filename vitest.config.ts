import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // os testes de integração recriam o banco: um arquivo por vez
    fileParallelism: false,
  },
});
