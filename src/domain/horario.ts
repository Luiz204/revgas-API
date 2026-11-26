/**
 * Horário de funcionamento do depósito.
 * Formato: "seg-sab 07:00-20:00; dom 07:00-12:00"  (vazio = sempre aberto)
 */
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

interface Faixa {
  dias: Set<number>;
  abre: number; // minutos desde 00:00
  fecha: number;
}

export function parseHorario(spec: string): Faixa[] {
  if (!spec.trim()) return [];
  return spec.split(';').map((parte) => {
    const m = parte.trim().toLowerCase().match(/^([a-z]{3})(?:-([a-z]{3}))?\s+(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
    if (!m) throw new Error(`HORARIO_FUNCIONAMENTO inválido: "${parte.trim()}"`);
    const [, d1, d2, h1, m1, h2, m2] = m;
    const i1 = DIAS.indexOf(d1);
    const i2 = DIAS.indexOf(d2 ?? d1);
    if (i1 < 0 || i2 < 0) throw new Error(`Dia inválido em "${parte.trim()}"`);
    const dias = new Set<number>();
    for (let i = i1; ; i = (i + 1) % 7) {
      dias.add(i);
      if (i === i2) break;
    }
    return { dias, abre: +h1 * 60 + +m1, fecha: +h2 * 60 + +m2 };
  });
}

/** Dia da semana e minutos do dia no fuso do depósito. */
export function relogio(date: Date, timeZone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { dia, minutos: +p.hour * 60 + +p.minute };
}

export function estaAberto(faixas: Faixa[], date: Date, timeZone: string) {
  if (!faixas.length) return true;
  const { dia, minutos } = relogio(date, timeZone);
  return faixas.some((f) => f.dias.has(dia) && minutos >= f.abre && minutos < f.fecha);
}

/** Próxima abertura, em texto: "hoje às 7h", "amanhã às 7h", "segunda às 7h". */
export function proximaAbertura(faixas: Faixa[], date: Date, timeZone: string): string | null {
  if (!faixas.length) return null;
  const { dia, minutos } = relogio(date, timeZone);
  const nomes = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  for (let k = 0; k < 8; k++) {
    const d = (dia + k) % 7;
    const abre = faixas.filter((f) => f.dias.has(d) && (k > 0 || f.abre > minutos)).map((f) => f.abre).sort((a, b) => a - b)[0];
    if (abre !== undefined) {
      const h = `${Math.floor(abre / 60)}h${abre % 60 ? String(abre % 60).padStart(2, '0') : ''}`;
      return `${k === 0 ? 'hoje' : k === 1 ? 'amanhã' : nomes[d]} às ${h}`;
    }
  }
  return null;
}
