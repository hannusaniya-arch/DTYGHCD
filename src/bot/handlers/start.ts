import { Telegraf } from 'telegraf';
import type { BotContext } from '../types';
import { prisma } from '../../db/prisma';
import { generateReferralCode } from '../../utils/ids';
import { mainMenuKeyboard } from '../keyboards';

export async function findOrCreateUser(ctx: BotContext) {
  const from = ctx.from;
  if (!from) throw new Error('No Telegram user on context');

  let user = await prisma.user.findUnique({ where: { telegramId: BigInt(from.id) } });
  if (user) return user;

  // /start payload carries the referral code, e.g. /start ref_AB12CD34EF
  const startPayload = ctx.message && 'text' in ctx.message ? ctx.message.text.split(' ')[1] : undefined;
  let referredById: bigint | undefined;

  if (startPayload?.startsWith('ref_')) {
    const referrer = await prisma.user.findUnique({ where: { referralCode: startPayload.slice(4) } });
    if (referrer) referredById = referrer.id;
  }

  user = await prisma.user.create({
    data: {
      telegramId: BigInt(from.id),
      username: from.username,
      firstName: from.first_name,
      lastName: from.last_name,
      languageCode: from.language_code,
      referralCode: generateReferralCode(),
      referredById,
    },
  });

  return user;
}

export function registerStartHandler(bot: Telegraf<BotContext>) {
  bot.start(async (ctx) => {
    const user = await findOrCreateUser(ctx);
    ctx.dbUserId = user.id;

    await ctx.reply(
      `👋 Welcome!\n\nBuy and receive real tokens directly to your wallet. Payments are verified independently on-chain — no manual submissions needed.\n\nUse the menu below to get started.`,
      mainMenuKeyboard
    );
  });

  bot.hears('❓ How It Works', async (ctx) => {
    await ctx.reply(
      [
        '*How it works*',
        '',
        '1️⃣ Pick a package (or the 🚀 Starter Purchase).',
        '2️⃣ Register your BEP20 wallet if you haven\'t already — that\'s where your COIN gets delivered.',
        '3️⃣ Tap *Pay Now* (or scan the QR) — pay with USDT, USDC, BTC, ETH, SOL or another supported token on the secure checkout page.',
        '4️⃣ Once your payment is confirmed, COIN is sent automatically to your registered wallet — no need to submit anything yourself.',
      ].join('\n'),
      { parse_mode: 'Markdown' }
    );
  });
}
