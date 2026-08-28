import { NotificationType } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { env } from '../config/env';

interface NotificationPayload {
  orderNumber?: string;
  amount?: string;
  network?: string;
  txHash?: string;
}

const MESSAGE_TEMPLATES: Record<NotificationType, (p: NotificationPayload) => string> = {
  PAYMENT_DETECTED: (p) =>
    `🔎 *Payment detected!*\n\nAmount: ${p.amount} USDT\nNetwork: ${p.network}\nOrder: ${p.orderNumber}\n\nWaiting for blockchain confirmation...`,
  PAYMENT_CONFIRMED: (p) => `✅ *Payment confirmed!*\n\n${p.amount} USDT received for order ${p.orderNumber}.`,
  TOKEN_DELIVERED: (p) =>
    `🪙 *Token delivery completed!*\n\nReceived: ${p.amount} COIN\nOrder: ${p.orderNumber}\nTransaction: \`${p.txHash}\``,
  ORDER_EXPIRED: (p) => `❌ *Order expired*\n\nOrder ${p.orderNumber} was not paid in time and has expired.`,
  ORDER_FAILED: (p) =>
    `⚠️ *Token delivery is temporarily pending.*\n\nYour payment for order ${p.orderNumber} has been detected and recorded. Support will handle any distribution issue.`,
  MANUAL_REVIEW: (p) => `⚠️ Order ${p.orderNumber} requires manual review by our support team.`,
  GENERIC: (p) => p.amount ?? '',
};

/**
 * Sends a Telegram message via the raw Bot API (HTTP), not through a
 * shared Telegraf instance. This module is imported by services that run
 * as SEPARATE processes on Railway (bot, api, workers) — a Telegraf
 * instance created in the `bot` process is not reachable from `api` or
 * `workers`. Hitting the Bot API directly means notifications work no
 * matter which process triggers them (e.g. a Zeno webhook landing on the
 * `api` service, or the distribution worker completing a payout).
 */
async function sendTelegramMessage(chatId: string, text: string) {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'Markdown' }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Telegram sendMessage failed: ${res.status} ${body}`);
  }
}

export async function notifyUser(userId: bigint, type: NotificationType, payload: NotificationPayload) {
  const message = MESSAGE_TEMPLATES[type](payload);

  await prisma.notification.create({
    data: { userId, type, message },
  });

  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await sendTelegramMessage(user.telegramId.toString(), message);
  } catch (err) {
    // Notification delivery failure should never roll back the underlying
    // order/payment state — it's logged and the record remains in the DB
    // for the user to see next time they open the bot.
    logger.error({ userId: userId.toString(), err }, 'failed to send telegram notification');
  }
}
