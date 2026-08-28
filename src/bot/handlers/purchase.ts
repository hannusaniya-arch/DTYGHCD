import { Telegraf, Markup } from 'telegraf';
import QRCode from 'qrcode';
import type { BotContext } from '../types';
import { prisma } from '../../db/prisma';
import { createOrder } from '../../services/orderService';
import { paymentScreenKeyboard } from '../keyboards';
import { getZenoCheckoutById } from '../../services/zenobank/client';
import { handleZenoWebhookEvent } from '../../services/zenobank/webhookHandler';

// Coin delivery is BEP20-only for this deployment — see wallet.ts, where
// wallet registration is likewise locked to BEP20.
const DELIVERY_NETWORK = 'BEP20' as const;

async function listPackages(ctx: BotContext, starterOnly: boolean, comboOnly: boolean) {
  if (comboOnly) {
    const combos = await prisma.comboOffer.findMany({ where: { isActive: true } });
    if (combos.length === 0) {
      await ctx.reply('No combo offers are currently available.');
      return;
    }
    for (const c of combos) {
      await ctx.reply(
        `🔥 *${c.name}*\n${c.priceUsdt} USDT → ${c.coinAmount} COIN + ${c.bonusCoinAmount} Bonus`,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([[Markup.button.callback('Buy this combo', `select_combo:${c.id}`)]]),
        }
      );
    }
    return;
  }

  const packages = await prisma.package.findMany({
    where: { isActive: true, isStarter: starterOnly },
    orderBy: { sortOrder: 'asc' },
  });

  if (packages.length === 0) {
    await ctx.reply('No packages available right now.');
    return;
  }

  for (const p of packages) {
    const bonusLine = p.bonusCoinAmount.gt(0) ? ` + ${p.bonusCoinAmount} Bonus` : '';
    await ctx.reply(
      `${p.emoji ?? '🪙'} *${p.name}*\n${p.priceUsdt} USDT → ${p.coinAmount} COIN${bonusLine}\n${p.description ?? ''}`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([[Markup.button.callback('Buy this package', `select_package:${p.id}`)]]),
      }
    );
  }
}

export async function startPurchase(
  ctx: BotContext,
  pending: { packageId?: number; comboOfferId?: number; couponCode?: string }
) {
  const wallet = await prisma.wallet.findUnique({
    where: { userId_network: { userId: ctx.dbUserId!, network: DELIVERY_NETWORK } },
  });

  if (!wallet) {
    ctx.session.pendingPurchase = pending;
    await ctx.reply(
      `You need to register a ${DELIVERY_NETWORK} wallet to receive COIN. Add one, then choose your package again.`,
      Markup.inlineKeyboard([[Markup.button.callback('➕ Add Wallet', 'add_wallet')]])
    );
    return;
  }

  try {
    const order = await createOrder({
      userId: ctx.dbUserId!,
      network: DELIVERY_NETWORK,
      destinationWalletId: wallet.id,
      packageId: pending.packageId,
      comboOfferId: pending.comboOfferId,
      couponCode: pending.couponCode,
    });

    ctx.session.pendingPurchase = undefined;
    await sendPaymentScreen(ctx, order.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not create order';
    await ctx.reply(`❌ ${message}`);
  }
}

export function registerPurchaseHandlers(bot: Telegraf<BotContext>) {
  bot.hears('💰 Buy COIN', (ctx) => listPackages(ctx, false, false));
  bot.hears('🚀 Starter Purchase', (ctx) => listPackages(ctx, true, false));
  bot.hears('🔥 Combo Offers', (ctx) => listPackages(ctx, false, true));

  bot.action(/select_package:(\d+)/, async (ctx) => {
    await ctx.answerCbQuery();
    await startPurchase(ctx, {
      packageId: Number(ctx.match[1]),
      couponCode: ctx.session.pendingPurchase?.couponCode,
    });
  });

  bot.action(/select_combo:(\d+)/, async (ctx) => {
    await ctx.answerCbQuery();
    await startPurchase(ctx, {
      comboOfferId: Number(ctx.match[1]),
      couponCode: ctx.session.pendingPurchase?.couponCode,
    });
  });

  bot.action(/show_qr:(.+)/, async (ctx) => {
    await ctx.answerCbQuery();
    const order = await prisma.order.findUniqueOrThrow({ where: { orderNumber: ctx.match[1] } });

    if (!order.zenoCheckoutUrl) {
      await ctx.reply('⚠️ No payment link found for this order yet.');
      return;
    }
    if (order.status !== 'PAYMENT_PENDING') {
      await ctx.reply(`This order is no longer awaiting payment (status: ${order.status}).`);
      return;
    }

    // The QR encodes the Zeno checkout link itself — scanning it opens the
    // same hosted payment page as the "Pay Now" button. Zeno's page then
    // lets the buyer pick USDT/USDC/BTC/ETH/SOL and shows the actual
    // on-chain deposit address + its own QR for whichever token they pick.
    const qrBuffer = await QRCode.toBuffer(order.zenoCheckoutUrl, { width: 400, margin: 1 });
    await ctx.replyWithPhoto(
      { source: qrBuffer },
      { caption: `Scan to open the payment page for order ${order.orderNumber}.\nAmount: ${order.expectedUsdtAmount} USDT` }
    );
  });

  bot.action(/cancel_order:(.+)/, async (ctx) => {
    await ctx.answerCbQuery();
    const order = await prisma.order.findUniqueOrThrow({ where: { orderNumber: ctx.match[1] } });
    if (order.status === 'PAYMENT_PENDING') {
      await prisma.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
      await ctx.reply(`Order ${order.orderNumber} cancelled.`);
    } else {
      await ctx.reply(`Order ${order.orderNumber} can no longer be cancelled (status: ${order.status}).`);
    }
  });

  // Webhooks are the primary path — this button is a manual fallback for
  // "I paid but haven't heard back yet", polling Zeno directly rather than
  // making the buyer wait on delivery retries.
  bot.action(/check_payment:(.+)/, async (ctx) => {
    await ctx.answerCbQuery('Checking...');
    const order = await prisma.order.findUniqueOrThrow({ where: { orderNumber: ctx.match[1] } });

    if (order.status !== 'PAYMENT_PENDING') {
      await ctx.reply(`Order status: ${order.status}`);
      return;
    }

    if (!order.zenoCheckoutId) {
      await ctx.reply('⏳ Payment session is still being set up — try again in a moment.');
      return;
    }

    try {
      const checkout = await getZenoCheckoutById(order.zenoCheckoutId);

      if (checkout.status === 'OPEN') {
        await ctx.reply('⏳ No payment detected yet.');
        return;
      }

      const eventType =
        checkout.status === 'COMPLETED'
          ? ('checkout.completed' as const)
          : checkout.status === 'PARTIALLY_PAID'
            ? ('checkout.partially_paid' as const)
            : ('checkout.expired' as const);

      await handleZenoWebhookEvent(`poll-${checkout.id}-${checkout.status}`, {
        type: eventType,
        data: {
          id: checkout.id,
          orderId: checkout.orderId,
          priceCurrency: checkout.priceCurrency,
          priceAmount: checkout.priceAmount,
          paidAmount: checkout.paidAmount ?? '0',
          status: checkout.status,
        },
      });

      const refreshed = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
      await ctx.reply(`Order status: ${refreshed.status}`);
    } catch (err) {
      await ctx.reply('Could not reach the payment gateway just now — please try again shortly.');
    }
  });
}

async function sendPaymentScreen(ctx: BotContext, orderId: bigint) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });

  if (!order.zenoCheckoutUrl) {
    await ctx.reply('⚠️ Could not start the payment session. Please try again.');
    return;
  }

  const minutesLeft = Math.max(0, Math.round((order.expiresAt.getTime() - Date.now()) / 60000));

  const text = [
    '━━━━━━━━━━━━━━━━',
    '💳 *PAYMENT*',
    '━━━━━━━━━━━━━━━━',
    '',
    `Amount:\n*${order.expectedUsdtAmount} USDT*`,
    '',
    `Order ID:\n${order.orderNumber}`,
    '',
    `⏳ Expires in ~${minutesLeft} minutes`,
    '',
    'Tap *Pay Now*, or scan the QR code below, to open the secure checkout page — pick USDT, USDC, BTC, ETH, SOL or another supported token there. Your COIN is sent automatically to your registered wallet once payment is confirmed.',
  ].join('\n');

  await ctx.reply(text, { parse_mode: 'Markdown', ...paymentScreenKeyboard(order.orderNumber, order.zenoCheckoutUrl) });

  const qrBuffer = await QRCode.toBuffer(order.zenoCheckoutUrl, { width: 400, margin: 1 });
  await ctx.replyWithPhoto({ source: qrBuffer }, { caption: `📲 Scan to pay — Order ${order.orderNumber}` });
}
