-- Estado da conversa por sessão: permite que QUALQUER canal (Typebot, Whaticket/n8n,
-- Telegram…) funcione só repassando o que o cliente clicou/digitou para POST /bot/conversa.
CREATE TABLE conversas (
  sessao        TEXT PRIMARY KEY,
  telefone      TEXT,
  canal         TEXT NOT NULL DEFAULT 'WHATSAPP',
  etapa         TEXT NOT NULL,
  dados         JSONB NOT NULL DEFAULT '{}'::jsonb,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX conversas_telefone_idx ON conversas(telefone);
