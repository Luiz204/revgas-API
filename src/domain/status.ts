import type { RevgasSale } from '../revgas/types.js';

/**
 * Etapa do pedido do ponto de vista do CLIENTE.
 * A RevGás fala em OPEN/ACTIVE/RECEIVED/WARNING/CONFIRM…; o cliente quer saber "cadê meu gás?".
 */
export type Etapa =
  | 'RECEBIDO'        // anotado, esperando entregador
  | 'COM_ENTREGADOR'  // entregador aceitou
  | 'A_CAMINHO'       // entregador saiu / avisou
  | 'ENTREGUE'
  | 'CANCELADO'
  | 'FALHOU'          // a RevGás recusou (nada foi criado)
  | 'VERIFICAR';      // timeout/erro 5xx: a venda PODE ter sido criada — conferir antes de repetir

export const ETAPAS_ABERTAS: Etapa[] = ['RECEBIDO', 'COM_ENTREGADOR', 'A_CAMINHO', 'VERIFICAR'];
export const ETAPAS_FINAIS: Etapa[] = ['ENTREGUE', 'CANCELADO', 'FALHOU'];

/** Só dá para cancelar pelo bot enquanto nenhum entregador pegou o pedido. */
export const podeCancelar = (e: Etapa) => e === 'RECEBIDO';

export interface EstadoEntrega {
  etapa: Etapa;
  entregador: string | null;
  saiuEm: Date | null;
  entregueEm: Date | null;
  canceladoEm: Date | null;
}

/** Converte a venda da RevGás (status + logs) na etapa que o cliente entende. */
export function etapaDaVenda(sale: RevgasSale): EstadoEntrega {
  const logs = [...(sale.logs ?? [])].sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at) || a.id - b.id);
  const ultimo = (s: string) => [...logs].reverse().find((l) => l.status === s);
  const cancel = ultimo('CANCEL');
  const confirm = ultimo('CONFIRM') ?? ultimo('CHECK');
  const warning = ultimo('WARNING');

  // Entregador atual = último que recebeu e não recusou depois
  let entregador: string | null = sale.deliverer_name ?? null;
  let comEntregador = false;
  for (const l of logs) {
    if (l.status === 'RECEIVED' || l.status === 'WARNING' || l.status === 'CONFIRM') {
      entregador = l.user_name ?? entregador;
      comEntregador = true;
    }
    if (l.status === 'IGNORED' || l.status === 'CANCEL_DELIVERY') comEntregador = false;
  }

  let etapa: Etapa = 'RECEBIDO';
  if (sale.status === 'CANCEL' || cancel) etapa = 'CANCELADO';
  else if (sale.status === 'CONFIRM' || sale.status === 'CHECK' || confirm) etapa = 'ENTREGUE';
  else if (comEntregador && (sale.status === 'WARNING' || warning)) etapa = 'A_CAMINHO';
  else if (comEntregador) etapa = 'COM_ENTREGADOR';

  return {
    etapa,
    entregador: etapa === 'RECEBIDO' ? null : entregador,
    saiuEm: warning ? new Date(warning.created_at) : null,
    entregueEm: confirm ? new Date(confirm.created_at) : sale.delivered_at ? new Date(sale.delivered_at) : null,
    canceladoEm: cancel ? new Date(cancel.created_at) : sale.canceled_at ? new Date(sale.canceled_at) : null,
  };
}
