import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { RevgasError } from '../revgas/client.js';

/** Erro de regra de negócio. `mensagem` é o texto pronto para o cliente ler no canal. */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const naoEncontrado = (o: string) => new AppError(404, 'NAO_ENCONTRADO', `${o} não encontrado`);

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ erro: 'DADOS_INVALIDOS', mensagem: 'Dados inválidos', detalhes: err.flatten() });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ erro: err.code, mensagem: err.message, ...err.extra });
    return;
  }
  if (err instanceof RevgasError) {
    res.status(502).json({ erro: 'ERRO_REVGAS', mensagem: err.message, revgas: { status: err.status, body: err.body } });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ erro: 'JSON_INVALIDO', mensagem: 'JSON inválido' });
    return;
  }
  console.error(err);
  res.status(500).json({ erro: 'ERRO_INTERNO', mensagem: 'Erro interno' });
};

export const exigirChave =
  (chaves: string[]): RequestHandler =>
  (req, _res, next) => {
    const k = req.header('x-api-key');
    if (!k || !chaves.includes(k)) return next(new AppError(401, 'NAO_AUTORIZADO', 'Envie um x-api-key válido'));
    next();
  };
