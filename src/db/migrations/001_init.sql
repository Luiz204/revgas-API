-- =====================================================================
-- RevGás Pedidos API
-- Backend que recebe pedidos de gás e água de QUALQUER canal (WhatsApp,
-- Telegram, Instagram, site…) e cria a venda no ERP da RevGás.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Cliente identificado pelo telefone. Quando a chave da RevGás tem acesso
-- a /customers, guardamos também o id do cliente no ERP.
CREATE TABLE clientes (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  telefone           TEXT NOT NULL UNIQUE,          -- só dígitos, com DDD (ex.: 86999990001)
  nome               TEXT,
  revgas_customer_id BIGINT,
  -- endereço padrão (o último usado)
  rua                TEXT,
  numero             TEXT,
  bairro             TEXT,
  cidade             TEXT,
  uf                 TEXT,
  complemento        TEXT,
  referencia         TEXT,
  criado_em          TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- O que o bot oferece. Gás e água viram botões; cada item aponta para o
-- produto do ERP. Preço fica aqui porque a API da RevGás não informa preço.
CREATE TABLE produtos (
  id                     TEXT PRIMARY KEY,           -- ex.: P13, P20, P45, AGUA20
  tipo                   TEXT NOT NULL CHECK (tipo IN ('GAS','AGUA')),
  nome                   TEXT NOT NULL,              -- como aparece no botão
  descricao              TEXT,                       -- ajuda o cliente a escolher
  revgas_product_id      BIGINT NOT NULL,
  preco                  NUMERIC(10,2) NOT NULL CHECK (preco > 0),
  -- botijão/galão vazio: quem não tem o casco para trocar compra o vasilhame
  vasilhame_product_id   BIGINT,
  preco_vasilhame        NUMERIC(10,2),
  ativo                  BOOLEAN NOT NULL DEFAULT true,
  ordem                  INTEGER NOT NULL DEFAULT 0,
  atualizado_em          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pedidos (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  numero           SERIAL UNIQUE,                    -- número curto para falar com o cliente
  cliente_id       UUID NOT NULL REFERENCES clientes(id),
  canal            TEXT NOT NULL DEFAULT 'WHATSAPP', -- de onde veio (só informativo)
  -- chave de idempotência enviada pelo canal (ex.: id da sessão do Typebot):
  -- o mesmo clique repetido nunca cria duas vendas
  chave            TEXT NOT NULL UNIQUE,
  status           TEXT NOT NULL,                    -- ver src/domain/status.ts
  etapa            TEXT NOT NULL DEFAULT 'RECEBIDO', -- RECEBIDO | A_CAMINHO | ENTREGUE | CANCELADO | FALHOU | VERIFICAR
  total            NUMERIC(10,2) NOT NULL,
  pagamento        TEXT NOT NULL,                    -- PIX | DINHEIRO | DEBITO | CREDITO
  troco_para       NUMERIC(10,2),
  endereco         JSONB NOT NULL,
  observacao       TEXT,
  revgas_sale_id   BIGINT UNIQUE,
  entregador       TEXT,
  erro             TEXT,
  payload_revgas   JSONB,
  criado_em        TIMESTAMPTZ NOT NULL DEFAULT now(),
  saiu_em          TIMESTAMPTZ,
  entregue_em      TIMESTAMPTZ,
  cancelado_em     TIMESTAMPTZ,
  sincronizado_em  TIMESTAMPTZ,
  atualizado_em    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX pedidos_cliente_idx ON pedidos(cliente_id, criado_em DESC);
CREATE INDEX pedidos_etapa_idx   ON pedidos(etapa);
CREATE INDEX pedidos_criado_idx  ON pedidos(criado_em);

CREATE TABLE pedido_itens (
  id                BIGSERIAL PRIMARY KEY,
  pedido_id         UUID NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  produto_id        TEXT NOT NULL,
  revgas_product_id BIGINT NOT NULL,
  descricao         TEXT NOT NULL,
  quantidade        INTEGER NOT NULL CHECK (quantidade > 0),
  preco_unitario    NUMERIC(10,2) NOT NULL
);
CREATE INDEX pedido_itens_pedido_idx ON pedido_itens(pedido_id);

-- Catálogo inicial (preços de exemplo — ajuste em PUT /api/v1/admin/produtos/:id).
-- Os ids de produto são do estabelecimento de testes 2580 da RevGás.
INSERT INTO produtos (id, tipo, nome, descricao, revgas_product_id, preco, vasilhame_product_id, preco_vasilhame, ordem) VALUES
  ('P13',    'GAS',  'Botijão 13 kg', 'o de cozinha',              26717, 125.00, 26718, 160.00, 1),
  ('P20',    'GAS',  'Botijão 20 kg', 'empilhadeira e comércio',   28117, 190.00, 28118, 220.00, 2),
  ('P45',    'GAS',  'Botijão 45 kg', 'restaurante e comércio',    23974, 480.00, 23975, 420.00, 3),
  ('AGUA20', 'AGUA', 'Água 20 L',     'galão',                     26255,  12.00, NULL,   NULL,  1);
