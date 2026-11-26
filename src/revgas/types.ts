// Tipos baseados na documentação oficial (revgas.stoplight.io) e em respostas reais da API.

export type RevgasPaymentType = 'MONEY' | 'PIX' | 'CARTAO_DE_DEBITO' | 'CARTAO_DE_CREDITO';

export interface RevgasSaleCreate {
  establishment_id: number;
  customer_id?: number;
  location?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state_federation?: string;
  complement?: string;
  landmark?: string;
  observation?: string;
  channel: 'DISK' | 'SINO' | 'WHATSAPP';
  origin: 'ENTREGA' | 'REVGAS' | 'INTEGRATION';
  option: 'INDOOR' | 'OUTDOOR' | 'NORMAL';
  broadcast: 'OLD_SALE' | 'NEW_SALE' | 'NONE';
  products: { product_id: number; quantity: number; value: number }[];
  payments: { payment_type: RevgasPaymentType; value: number }[];
}

export interface RevgasSaleLog {
  id: number;
  sale_id: number;
  status: string; // OPEN, ACTIVE, RECEIVED, IGNORED, WARNING, CONFIRM, CHECK, CANCEL_DELIVERY, CANCEL
  user_id?: number;
  user_name?: string;
  created_at: string;
}

export interface RevgasSale {
  id: number;
  status: string;
  total: number;
  observation?: string;
  customer_id?: number | null;
  deliverer_id?: number | null;
  deliverer_name?: string | null;
  logs: RevgasSaleLog[];
  delivered_at?: string | null;
  canceled_at?: string | null;
  created_at?: string;
}

export interface RevgasCustomer {
  id: number;
  name?: string;
  phones?: string[];
  location?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state_federation?: string;
  complement?: string;
  landmark?: string;
}

export interface RevgasCustomerCreate {
  name: string;
  type: 'PHYSICAL';
  phones: string[]; // formato da RevGás: 55 + DDD + número
  location?: string;
  number?: string;
  neighborhood?: string;
  city?: string;
  state_federation?: string;
  complement?: string;
  landmark?: string;
}

export interface RevgasPage<T> {
  data: T[];
  pagination: { page: number; count: number; total_count: number; has_next?: boolean };
}
