# Como o bot fala

O responsável pela RevGás reclamou que o bot parecia robótico. A regra aqui é simples:
**o bot fala como o atendente do depósito**, não como uma IA. Todas as frases estão em
`src/domain/mensagens.ts`; nenhuma é gerada na hora por modelo de linguagem, então o
dono sabe exatamente o que o cliente vai ler.

## Regras

| Faça | Não faça |
|---|---|
| "Opa, boa tarde, Ana! Vai ser o de sempre?" | "Olá! Como posso te ajudar hoje? 😊" |
| "Qual botijão?" | "Ótima escolha! Qual produto você deseja adquirir?" |
| "Fechado, Ana! Pedido nº 12 anotado. Chega em uns 30 a 40 minutos." | "Seu pedido foi registrado com sucesso! Ficarei feliz em ajudar com mais alguma coisa." |
| "O Lucas tá a caminho com seu pedido." | "Informamos que seu pedido encontra-se em rota de entrega." |
| "Não entendi. Escolhe uma das opções aí embaixo:" | "Desculpe, não compreendi sua solicitação. Poderia reformular?" |

- **Curto.** Uma ideia por mensagem.
- **Com o número que importa:** preço, total, número do pedido, prazo, nome do entregador.
- **Do jeito que se fala:** "pra", "tá", "já já", "o de sempre", "o casco".
- **Pelo nome**, quando o cliente já comprou antes.
- **No máximo um emoji** por mensagem, de preferência só nos botões.
- **Sem**: "Claro!", "Perfeito!", "Ótima escolha!", "Ficarei feliz em ajudar", "Prezado cliente",
  "Certamente", travessão "—".
- **Algumas frases têm duas versões**, escolhidas pelo telefone do cliente ou pelo número do pedido,
  para a conversa não ficar idêntica toda vez (o mesmo cliente sempre vê a mesma versão).

Um teste automatizado (`tests/dominio.test.ts`) falha se alguém colocar uma dessas expressões
proibidas ou uma frase longa demais.

## Coisas do negócio que o bot sabe

- **Troca de botijão.** Quem não tem o botijão vazio para trocar compra o casco junto
  ("Não tenho (+ R$ 160,00 o casco)").
- **Troco.** Sugere as notas mais comuns (R$ 140, R$ 150, R$ 200 para um pedido de R$ 125).
- **O de sempre.** Cliente que já comprou repete o último pedido com um clique, no mesmo endereço e pagamento.
- **Horário.** Fora do horário, diz quando abre e o telefone do depósito.
- **Cancelamento.** Só pelo bot enquanto nenhum entregador pegou o pedido. Depois disso, manda ligar.
