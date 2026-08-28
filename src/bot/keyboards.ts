import { Markup } from 'telegraf';
import type { NetworkType } from '@prisma/client';

export const mainMenuKeyboard = Markup.keyboard([
  ['💰 Buy COIN', '🔥 Combo Offers'],
  ['🚀 Starter Purchase', '👛 My Wallet'],
  ['🪙 My COIN', '📜 Transactions'],
  ['🎟 Coupons', '👥 Referral'],
  ['❓ How It Works', '🆘 Support'],
]).resize();

export function networkSelectKeyboard(prefix: string) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🟡 BEP20', `${prefix}:BEP20`)],
    [Markup.button.callback('🔴 TRC20', `${prefix}:TRC20`)],
    [Markup.button.callback('🔵 ERC20', `${prefix}:ERC20`)],
  ]);
}

export function paymentScreenKeyboard(orderNumber: string, checkoutUrl: string) {
  return Markup.inlineKeyboard([
    [Markup.button.url('💳 Pay Now', checkoutUrl)],
    [Markup.button.callback('🔳 Show QR', `show_qr:${orderNumber}`)],
    [Markup.button.callback('🔄 Check Payment', `check_payment:${orderNumber}`)],
    [Markup.button.callback('❌ Cancel', `cancel_order:${orderNumber}`)],
  ]);
}

export function transactionLinksKeyboard(paymentUrl?: string, tokenUrl?: string) {
  const rows = [];
  if (paymentUrl) rows.push([Markup.button.url('🔎 View Payment TX', paymentUrl)]);
  if (tokenUrl) rows.push([Markup.button.url('🔎 View Token TX', tokenUrl)]);
  return Markup.inlineKeyboard(rows);
}

export const networkEmoji: Record<NetworkType, string> = {
  BEP20: '🟡',
  TRC20: '🔴',
  ERC20: '🔵',
};

// --- Admin menu (only ever shown to allow-listed Telegram IDs — see
// isAdmin in bot/index.ts and the guard at the top of each admin handler) ---

export const adminMenuKeyboard = Markup.keyboard([
  ['📊 Dashboard', '📦 Orders'],
  ['🥉 Packages', '🎟 Manage Coupons'],
  ['⚙️ Coin Settings', '🔍 Find Order'],
  ['🔙 Back to Customer Menu'],
]).resize();

export function orderResolveKeyboard(orderNumber: string) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('✅ Credit as Paid & Send', `resolve:CREDIT_AS_PAID:${orderNumber}`)],
    [Markup.button.callback('🔁 Force Distribution', `resolve:FORCE_DISTRIBUTION:${orderNumber}`)],
    [Markup.button.callback('↩️ Refund / Cancel', `resolve:REFUND_MARK_CANCELLED:${orderNumber}`)],
    [Markup.button.callback('❌ Close (no action)', `resolve:REJECT:${orderNumber}`)],
  ]);
}
