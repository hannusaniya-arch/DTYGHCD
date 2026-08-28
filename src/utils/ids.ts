import { customAlphabet } from 'nanoid';

// Uppercase alphanumeric, no ambiguous chars (0/O, 1/I) — easy for a user to
// read back over the phone or retype into a support ticket.
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const nanoid = customAlphabet(alphabet, 8);

export function generateOrderNumber(): string {
  return `ORD-${nanoid()}`;
}

export function generateReferralCode(): string {
  return nanoid(10);
}

export function generateCouponCode(prefix = 'PROMO'): string {
  return `${prefix}-${nanoid(6)}`;
}
