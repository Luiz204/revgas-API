/**
 * Entende texto livre com regras simples (sem IA): o cliente pode clicar no botão
 * OU digitar "quero um gás", "cadê meu pedido", "Rua X, 123, Centro"…
 */

const sem = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/** Intenções do menu a partir do texto digitado. */
export function intencao(texto: string): string | null {
  const t = sem(texto);
  if (!t) return null;
  if (/\b(cade|status|demor|chega|onde ta|saiu|meu pedido)/.test(t)) return 'STATUS';
  if (/\bcancel/.test(t)) return 'CANCELAR';
  if (/\b(atendente|humano|pessoa|falar com|ligar)/.test(t)) return 'ATENDENTE';
  if (/\b(de sempre|mesmo|repet|igual)/.test(t)) return 'REPETIR';
  if (/\b(agua|galao|garrafao)/.test(t)) return 'AGUA';
  if (/\b(gas|botijao|bujao|butijao|p13|p 13|13 ?kg)/.test(t)) return 'GAS';
  return null;
}

export const ehSim = (t: string) => /^(s|sim|isso|isso mesmo|pode|pode mandar|ok|confirmo|confirmar|manda|beleza|blz|certo)\b/.test(sem(t));
export const ehNao = (t: string) => /^(n|nao|não|mudar|outro|errado)\b/.test(sem(t));

/** "2", "dois", "2 botijões" → 2 */
export function numero(texto: string): number | null {
  const t = sem(texto);
  const extenso: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6 };
  const m = t.match(/\d+/);
  if (m) return Number(m[0]);
  for (const [k, v] of Object.entries(extenso)) if (new RegExp(`\\b${k}\\b`).test(t)) return v;
  return null;
}

/** "150", "R$ 150,00", "troco pra 200" → 150 / 200; "não precisa" → 0 */
export function valor(texto: string): number | null {
  const t = sem(texto);
  if (/^(nao|sem troco|nao precisa|sem)\b/.test(t)) return 0;
  const m = t.match(/(\d+(?:[.,]\d{1,2})?)/);
  return m ? Number(m[1].replace(',', '.')) : null;
}

/**
 * Endereço digitado numa linha só:
 *   "Rua Doutor Ernani Araújo, 2929, São João, perto da praça"
 *   "Av Frei Serafim 1500 Centro"
 *   "Rua A, 10 - Bairro B"
 */
export function endereco(texto: string): { rua?: string; numero?: string; bairro?: string; referencia?: string } {
  const partes = texto
    .split(/\s*[,;\n]\s*|\s+-\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!partes.length) return {};

  let rua = partes[0];
  let numero: string | undefined;
  let resto = partes.slice(1);

  // número colado na rua: "Av Frei Serafim 1500" (opcionalmente seguido do bairro)
  const colado = rua.match(/^(.*?\D)\s+(\d+[a-zA-Z]?|s\/?n)\b\s*(.*)$/i);
  if (colado) {
    rua = colado[1].trim();
    numero = colado[2];
    if (colado[3]) resto = [colado[3], ...resto];
  } else if (resto.length && /^(n[º°o.]?\s*)?(\d+[a-zA-Z]?|s\/?n)$/i.test(resto[0])) {
    numero = resto[0].replace(/^n[º°o.]?\s*/i, '');
    resto = resto.slice(1);
  }
  const bairro = resto[0];
  const referencia = resto.slice(1).join(', ') || undefined;
  return { rua: rua || undefined, numero, bairro, referencia };
}
