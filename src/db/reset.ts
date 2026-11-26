// Apaga TODOS os dados e recria as tabelas (use antes de uma apresentação).
import { migrate } from './migrate.js';
import { pool } from './pool.js';

await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
await migrate();
console.log('Banco zerado e recriado.');
await pool.end();
