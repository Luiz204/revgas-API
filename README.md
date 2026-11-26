# RevGás Pedidos API

Backend que recebe pedidos de **gás e água** de qualquer canal (WhatsApp, Typebot, Telegram,
Instagram, site…) e cria a **venda no ERP da RevGás**, cuidando de toda a lógica no meio do
caminho: quem é o cliente, preço, casco, troco, endereço, horário, venda sem duplicar e
acompanhamento da entrega.

> O canal não importa. O cliente diz "Oi, o gás!" por onde quiser, o canal repassa para esta
> API, e a API conversa com o ERP RevGás usando a KEY de acesso a **Vendas** e **Clientes**.

**No ar:** [revgas-pedidos-api.vercel.app](https://revgas-pedidos-api.vercel.app) ·
[simulador](https://revgas-pedidos-api.vercel.app/chat.html) ·
[painel](https://revgas-pedidos-api.vercel.app/painel.html) ·
[documentação](https://revgas-pedidos-api.vercel.app/docs)
(as chaves de acesso ficam nas variáveis de ambiente da Vercel; a página pede a chave ao abrir).
Rodando com o ERP **simulado**: nenhuma venda vai para a RevGás de verdade.

```
 Cliente ── WhatsApp / Typebot / Telegram / IG / site ──►  RevGás Pedidos API  ◄──► ERP RevGás
 "Oi, o gás!"              (só repassa)                     (toda a lógica)        KEY → Vendas
                                                                  │                KEY → Clientes
                                                            Painel do gestor
```

## O problema

1. O chatbot que o dono colocou parecia **robótico**.
2. Pedir gás pelo bot dava trabalho, e a venda precisava cair no ERP da RevGás **sem erro**:
   sem pedido duplicado, com o cliente certo, o preço certo e o status real da entrega.

## A solução, em regras de negócio

| Situação | O que o backend faz |
|---|---|
| Cliente manda mensagem | Identifica pelo **telefone**. Se a KEY tiver acesso a clientes, busca no ERP e aproveita nome e endereço de quem já compra por telefone |
| Cliente que já comprou | Chama pelo nome e oferece **"o de sempre"** (mesmo produto, endereço e pagamento) em um clique |
| Escolha do produto | **Botões** com preço: Gás (13, 20, 45 kg) ou Água. Também entende texto: "quero um gás", "2 galão de água" |
| Gás sem botijão vazio | Pergunta se tem o casco para trocar. Se não tiver, **vende o casco junto** (o produto vasilhame do ERP) |
| Endereço | Confirma o último usado ou lê o endereço digitado numa linha ("Rua X, 123, Bairro, perto da praça") |
| Pagamento | Pix, dinheiro (com **sugestão de troco** em notas comuns) ou cartão na maquininha |
| Confirmação | Mostra o resumo com total e só cria a venda depois do "Pode mandar" |
| Clique repetido / internet ruim | **Idempotência**: a mesma confirmação nunca vira duas vendas |
| Já tem pedido a caminho | Não abre outro sem querer; oferece "Cadê meu pedido?" ou "Pedir mais" |
| ERP fora do ar | Erro 4xx → pedido FALHOU, pode tentar de novo. Timeout/5xx → **VERIFICAR** (a venda pode ter entrado), nunca reenvia às cegas |
| Limite da RevGás | Fila de **1 requisição por segundo** e nova tentativa só em 429 ou lock |
| "Cadê meu gás?" | Busca o status real no ERP e responde: na fila / o Lucas pegou / a caminho / entregue |
| Cancelamento | Pelo bot só antes de um entregador pegar. Depois, manda ligar para o depósito |
| Fora do horário | Diz quando abre e o telefone (`HORARIO_FUNCIONAMENTO`) |
| Chave da RevGás | **Descobre sozinha o que a KEY libera.** Com acesso a clientes: cadastra/busca no ERP e manda `customer_id`. Só vendas: guarda o cliente aqui e põe nome/telefone na observação |
| Linguagem | Frases curtas de atendente de depósito, todas em `src/domain/mensagens.ts` ([guia](docs/linguagem.md)). Um teste barra frases com cara de IA |

## Como o canal conversa com o backend

Duas formas, para qualquer canal:

**1. Motor de conversa** (usado pelo Typebot, Whaticket/n8n e pelo simulador): o canal só repassa.

```http
POST /api/v1/bot/conversa      x-api-key: bot-demo-key
{ "sessao": "abc", "telefone": "86999990001", "entrada": "GAS" }
```
```json
{ "mensagem": "Qual botijão?…", "opcoes": ["Botijão 13 kg · R$ 125,00", …], "ids": ["P13", …], "esperando": "botao" }
```

**2. Rotas por etapa** (para um app ou site com tela própria):
`POST /bot/inicio`, `GET /bot/produtos`, `POST /bot/item`, `GET /bot/endereco`, `POST /bot/carrinho`,
`POST /bot/resumo`, `POST /bot/pedidos`, `POST /bot/repetir`, `GET /bot/status`, `POST /bot/cancelar`.

**Gestor** (`x-api-key` de admin): `GET /admin/pedidos`, `GET /admin/resumo`, `PUT /admin/produtos/:id`,
`GET /admin/integracao`, `POST /admin/pedidos/:id/cancelar`.

Documentação completa: **http://localhost:3333/docs**

## Rodando (Windows, PowerShell)

Pré-requisitos: **Node 20+** e **Docker Desktop** aberto.

```powershell
npm install
copy .env.example .env
docker compose up -d db
npm run db:reset
npm run dev
```

- Simulador de canal: **http://localhost:3333/chat.html?key=bot-demo-key**
- Painel do gestor: **http://localhost:3333/painel.html?key=admin-demo-key**
- Documentação: **http://localhost:3333/docs**
- Typebot: veja [docs/typebot.md](docs/typebot.md)

Testes (precisam de um Postgres; o teste apaga e recria o banco informado):

```powershell
$env:DATABASE_URL="postgres://revgas:revgas@localhost:5432/revgas_pedidos_test"; npm test
```

(Crie o banco antes: `docker compose exec db createdb -U revgas revgas_pedidos_test`.)

## ERP de verdade × simulado

O padrão é `REVGAS_MODE=mock`: um ERP simulado em que a entrega anda sozinha
(entregador pega em ~8 s, sai em ~16 s, entrega em ~30 s). Assim dá para apresentar sem
criar vendas reais. A chave da turma é de **produção**, e vendas de teste já chegaram a
entregadores reais.

Para ver o que a sua KEY libera na RevGás real, sem criar nada:

```powershell
$env:REVGAS_API_KEY="<sua chave>"; npm run revgas:check
```

Para usar o ERP real: `REVGAS_MODE=live`, `REVGAS_API_KEY=<chave>` e mantenha
`REVGAS_BROADCAST=NONE` enquanto for teste.

## Deploy (Vercel + Neon)

- `api/index.js` é a entrada da função serverless; aplica as migrações no primeiro acesso
  (com trava no banco) e usa o app Express compilado em `dist/`.
- Variáveis: `DATABASE_URL` (Neon, conexão *pooler*), `BOT_API_KEYS`, `ADMIN_API_KEYS`,
  `REVGAS_MODE=mock`, `MOCK_STORE=db` (o ERP simulado guarda as vendas no banco, porque a
  memória não sobrevive entre requisições), `PG_POOL_MAX=3`, `SYNC_ENABLED=false`
  (o status é buscado quando o cliente ou o painel pedem).
- Todo push na `main` publica de novo. O CI do GitHub Actions roda os testes em cada push.

## Estrutura

```
src/
  domain/        regras puras: mensagens (linguagem), status da entrega, horário, leitura de texto
  revgas/        cliente HTTP do ERP (fila 1 req/s, retry seguro, descoberta da KEY) e ERP simulado
  services/      clientes, pedidos (núcleo), conversa (motor), bot (etapas), admin
  http/          rotas e erros
  db/migrations  tabelas: clientes, produtos, pedidos, pedido_itens, conversas
public/          simulador de canal (chat.html) e painel do gestor (painel.html)
api/             entrada serverless da Vercel
typebot/         fluxo pronto para importar no Typebot
tests/           59 testes: fluxo completo, regras, conversa por botão e por texto, linguagem, cliente HTTP
```
