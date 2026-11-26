-- ERP RevGás SIMULADO (REVGAS_MODE=mock com MOCK_STORE=db): usado no deploy serverless,
-- onde a memória não sobrevive entre requisições. Não é usado com o ERP real.
CREATE SEQUENCE IF NOT EXISTS mock_revgas_venda_seq START 900000000;
CREATE SEQUENCE IF NOT EXISTS mock_revgas_cliente_seq START 7000000;
CREATE TABLE IF NOT EXISTS mock_revgas_vendas (id BIGINT PRIMARY KEY, dados JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS mock_revgas_clientes (id BIGINT PRIMARY KEY, telefone TEXT, dados JSONB NOT NULL);
CREATE INDEX IF NOT EXISTS mock_revgas_clientes_tel_idx ON mock_revgas_clientes(telefone);
