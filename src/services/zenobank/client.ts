import { env } from '../../config/env';
import { logger } from '../../utils/logger';

/**
 * Thin client for the Zeno Bank hosted-checkout API.
 * Docs: https://docs.zenobank.io/api-reference/api-overview
 *
 * Zeno owns wallet management, blockchain monitoring, and fund sweeps on
 * the payment-collection side — we only need to (1) create a checkout,
 * (2) optionally poll it, and (3) verify + handle its webhooks. Our own
 * token *distribution* to the buyer's wallet still happens on our side
 * (see services/tokenDistributionService.ts) since Zeno only handles
 * incoming payment for the order, not outgoing delivery of our token.
 */

export interface ZenoCheckout {
  id: string;
  orderId: string;
  priceCurrency: string;
  priceAmount: string;
  paidAmount?: string;
  status: 'OPEN' | 'COMPLETED' | 'EXPIRED' | 'PARTIALLY_PAID';
  expiresAt: string;
  checkoutUrl: string;
  createdAt: string;
  successRedirectUrl: string | null;
}

export class ZenoApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: unknown
  ) {
    super(message);
    this.name = 'ZenoApiError';
  }
}

async function zenoFetch<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`${env.ZENOBANK_API_BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': env.ZENOBANK_API_KEY,
      ...(init.headers || {}),
    },
  });

  const body = await res.json().catch(() => ({}));

  if (!res.ok) {
    logger.error({ path, status: res.status, body }, 'zenobank API error');
    throw new ZenoApiError(`Zeno Bank API request failed: ${res.status}`, res.status, body);
  }

  return body as T;
}

interface CreateCheckoutInput {
  orderId: string;
  priceAmount: string; // decimal string, e.g. "1.00"
  priceCurrency: string; // ISO 4217, e.g. "USD"
  successRedirectUrl?: string;
}

export async function createZenoCheckout(input: CreateCheckoutInput): Promise<ZenoCheckout> {
  return zenoFetch<ZenoCheckout>('/api/v1/checkouts', {
    method: 'POST',
    body: JSON.stringify({
      orderId: input.orderId,
      priceAmount: input.priceAmount,
      priceCurrency: input.priceCurrency,
      successRedirectUrl: input.successRedirectUrl || env.ZENOBANK_SUCCESS_REDIRECT_URL || undefined,
    }),
  });
}

export async function getZenoCheckoutById(checkoutId: string): Promise<ZenoCheckout> {
  return zenoFetch<ZenoCheckout>(`/api/v1/checkouts/${checkoutId}`, { method: 'GET' });
}
