import { Telegraf, Markup } from 'telegraf';
import type { BotContext } from '../types';
import { prisma } from '../../db/prisma';
import { isValidAddressForNetwork, normalizeAddress } from '../../utils/addressValidation';
import { startPurchase } from './purchase';

// Coin delivery is BEP20-only for this deployment, so wallet registration
// skips the network-selection step entirely.
const DELIVERY_NETWORK = 'BEP20' as const;

export function registerWalletHandlers(bot: Telegraf<BotContext>) {
  bot.hears('👛 My Wallet', async (ctx) => {
    const wallet = await prisma.wallet.findUnique({
      where: { userId_network: { userId: ctx.dbUserId!, network: DELIVERY_NETWORK } },
    });

    if (!wallet) {
      await ctx.reply(
        'You have not added a wallet yet. Add one to receive tokens.',
        Markup.inlineKeyboard([[Markup.button.callback('➕ Add Wallet', 'add_wallet')]])
      );
      return;
    }

    await ctx.reply(
      `*Your COIN delivery wallet (BEP20):*\n\`${wallet.address}\``,
      { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('✏️ Update Wallet', 'add_wallet')]]) }
    );
  });

  bot.action('add_wallet', async (ctx) => {
    await ctx.answerCbQuery();
    ctx.session.awaitingWalletAddress = DELIVERY_NETWORK;
    await ctx.reply(
      `Send your ${DELIVERY_NETWORK} (BSC) wallet address.\n\n⚠️ We will *never* ask for your seed phrase, private key, or recovery phrase — only your public address.`,
      { parse_mode: 'Markdown' }
    );
  });

  bot.on('text', async (ctx, next) => {
    if (!ctx.session.awaitingWalletAddress) return next();

    const network = ctx.session.awaitingWalletAddress;
    const address = ctx.message.text.trim();

    if (!isValidAddressForNetwork(address, network)) {
      await ctx.reply(`❌ That doesn't look like a valid ${network} address. Please try again.`);
      return;
    }

    const normalized = normalizeAddress(address, network);

    await prisma.wallet.upsert({
      where: { userId_network: { userId: ctx.dbUserId!, network } },
      update: { address: normalized },
      create: { userId: ctx.dbUserId!, network, address: normalized },
    });

    ctx.session.awaitingWalletAddress = undefined;
    await ctx.reply(`✅ Wallet saved.\n\nYour ${network} token delivery wallet:\n\`${normalized}\``, {
      parse_mode: 'Markdown',
    });

    // If they got here mid-purchase (no wallet yet when they picked a
    // package), pick that purchase back up automatically now.
    const pending = ctx.session.pendingPurchase;
    if (pending && (pending.packageId || pending.comboOfferId)) {
      await startPurchase(ctx, pending);
    }
  });
}
