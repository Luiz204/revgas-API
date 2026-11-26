# Typebot ligado ao backend

O fluxo do Typebot tem só **4 grupos**, porque quem conduz o atendimento é o backend
(`POST /api/v1/bot/conversa`). O Typebot apenas:

1. manda para a API o que o cliente clicou ou digitou;
2. mostra a `mensagem` que voltou;
3. se a API pedir botões, desenha os botões (`opcoes`) e devolve o `id` do escolhido;
4. se a API pedir texto, deixa o cliente digitar;
5. volta para o passo 1.

Preço, cardápio, regras do depósito, endereço salvo, "o de sempre", status da entrega e
**todas as frases** ficam no backend. Para mudar uma frase ou um preço, não se mexe no Typebot.

```
[Configuração] ──► [Backend: POST /bot/conversa] ──► mostra {{Mensagem}}
                          ▲                              │
                          │          Esperando = botao ──┴──► [Botões do backend] ─┐
                          │          Esperando = texto ─────► [Texto do cliente] ──┤
                          └────────────────────────────────────────────────────────┘
```

## 1. Deixe a API acessível na internet

O Typebot roda nos servidores dele, então ele **não enxerga `localhost`**.

**A API já está publicada em `https://revgas-pedidos-api.vercel.app`**: use esse endereço e
pule para o passo 2. As outras opções servem para rodar a sua própria cópia:

- **Túnel do seu computador (mais rápido para a apresentação):**
  ```
  npx cloudflared tunnel --url http://localhost:3333
  ```
  Ele mostra um endereço `https://….trycloudflare.com`. Use esse endereço no passo 3.
- **Publicar a API** (Render, Railway, Fly.io ou Vercel + um Postgres como Neon).

## 2. Importe o fluxo

1. Entre em [typebot.io](https://typebot.io) (o plano grátis serve).
2. **Create a typebot → Import a file** e escolha `typebot/revgas-pedidos.typebot.json`.

## 3. Configure o endereço e a chave

No grupo **Configuração**, edite os dois primeiros blocos:

| Variável | Valor |
|---|---|
| `API_URL` | `https://revgas-pedidos-api.vercel.app` (ou o endereço do seu túnel), **sem barra no final** |
| `API_KEY` | a chave do bot: `BOT_API_KEYS` na Vercel, ou `bot-demo-key` rodando localmente |

Clique em **Test** e converse. Para mostrar o painel ao mesmo tempo, abra
`http://localhost:3333/painel.html`.

## 4. (Opcional) WhatsApp

No canal WhatsApp do Typebot, acrescente no grupo **Configuração** um bloco
**Set variable → Telefone → Phone number**. Assim o backend já recebe o número e não
precisa perguntar. Com o Whaticket/n8n, é a mesma chamada HTTP: o `sessao` pode ser o id
do ticket e o `telefone` o número do contato.

## Se a importação falhar: montar à mão (5 minutos)

Variáveis: `API_URL`, `API_KEY`, `Sessao`, `Telefone`, `Entrada`, `Mensagem`, `Opcoes`, `Ids`, `Esperando`, `Escolha`.

1. **Grupo Configuração**
   - Set variable `API_URL` = endereço da API
   - Set variable `API_KEY` = `bot-demo-key`
   - Set variable `Sessao` → tipo **Random ID**
   - Set variable `Entrada` = `oi` → liga no grupo Backend
2. **Grupo Backend**
   - **HTTP request**: `POST {{API_URL}}/api/v1/bot/conversa`
     - Headers: `x-api-key: {{API_KEY}}` e `Content-Type: application/json`
     - Body (custom):
       ```json
       { "sessao": "{{Sessao}}", "telefone": "{{Telefone}}", "entrada": "{{Entrada}}", "canal": "TYPEBOT" }
       ```
     - Save in variables: `data.mensagem` → Mensagem, `data.opcoes` → Opcoes, `data.ids` → Ids, `data.esperando` → Esperando
   - **Text bubble**: `{{Mensagem}}`
   - **Condition**: `Esperando` = `botao` → grupo Botões; `Esperando` = `texto` → grupo Texto
3. **Grupo Botões**
   - **Buttons** com **dynamic items** = `Opcoes`, salvando em `Escolha`
   - **Set variable** `Entrada` → tipo **Map item with same index**: item `Escolha`, lista de origem `Opcoes`, lista de destino `Ids` → liga no grupo Backend
4. **Grupo Texto**
   - **Text input** salvando em `Entrada` → liga no grupo Backend

## Contrato da chamada

```http
POST /api/v1/bot/conversa
x-api-key: bot-demo-key
Content-Type: application/json

{ "sessao": "abc123", "telefone": "86999990001", "entrada": "GAS", "canal": "TYPEBOT" }
```

```json
{
  "mensagem": "Qual botijão?\nBotijão 13 kg (o de cozinha): R$ 125,00\n…",
  "botoes": [{ "id": "P13", "texto": "Botijão 13 kg · R$ 125,00" }, …],
  "opcoes": ["Botijão 13 kg · R$ 125,00", …],
  "ids": ["P13", …],
  "esperando": "botao",
  "etapa": "PRODUTO"
}
```

`esperando` pode ser `botao`, `texto` ou `fim`. Quando o cliente pede atendente, vem
`transferirParaHumano: true`, que o Whaticket usa para passar o ticket para a fila humana.
