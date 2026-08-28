import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),

  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_WEBHOOK_URL: z.string().optional().default(''),
  SUPPORT_TELEGRAM_USERNAME: z.string().optional().default('@support'),

  // Admin access, in the SAME bot as customers (see src/bot/index.ts) —
  // gated by Telegram ID allow-list rather than a separate bot/token.
  // Comma-separated numeric Telegram user IDs; get yours from @userinfobot.
  ADMIN_TELEGRAM_IDS: z.string().optional().default(''),

  API_PORT: z.coerce.number().default(4000),
  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('8h'),
  ADMIN_PANEL_ORIGIN: z.string().default('http://localhost:5173'),

  BSC_RPC_URL: z.string().min(1),
  BSC_USDT_CONTRACT: z.string().min(1),
  // ERC20/TRC20 are legacy/optional now that delivery is BEP20-only —
  // default to harmless placeholders so you don't have to fill them in.
  ETH_RPC_URL: z.string().optional().default('https://eth.llamarpc.com'),
  ETH_USDT_CONTRACT: z.string().optional().default('0xdAC17F958D2ee523a2206206994597C13D831ec7'),
  BSCSCAN_API_KEY: z.string().optional().default(''),
  ETHERSCAN_API_KEY: z.string().optional().default(''),

  TRON_FULL_NODE: z.string().optional().default('https://api.trongrid.io'),
  TRON_USDT_CONTRACT: z.string().optional().default('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'),
  TRONGRID_API_KEY: z.string().optional().default(''),

  ZENOBANK_API_BASE_URL: z.string().default('https://api.zenobank.io'),
  ZENOBANK_API_KEY: z.string().min(1, 'ZENOBANK_API_KEY is required (starts with sk_)'),
  ZENOBANK_WEBHOOK_SECRET: z.string().min(1, 'ZENOBANK_WEBHOOK_SECRET is required (starts with whsec_)'),
  ZENOBANK_SUCCESS_REDIRECT_URL: z.string().optional().default(''),

  // Distribution signer. 'env-key' = a single hot wallet's private key read
  // straight from the server's environment (see DISTRIBUTION_WALLET_PRIVATE_KEY
  // below) — the pragmatic default for a single-network, small-scale bot.
  // Use 'aws-kms' / 'gcp-kms' / 'vault' instead once volume justifies the
  // extra setup. 'local-dev-only' is blocked outside NODE_ENV=development.
  KMS_PROVIDER: z.enum(['env-key', 'aws-kms', 'gcp-kms', 'vault', 'local-dev-only']).default('env-key'),
  DISTRIBUTION_SIGNER_KEY_REF: z.string().optional().default(''),
  LOCAL_DEV_SIGNER_PRIVATE_KEY: z.string().optional().default(''),
  DISTRIBUTION_WALLET_PRIVATE_KEY: z.string().optional().default(''),

  MONITOR_POLL_INTERVAL_MS: z.coerce.number().default(15000),
  ORDER_EXPIRY_MINUTES: z.coerce.number().default(15),

  NODE_ENV: z.string().default('development'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Fail fast and loudly — never run with partial/invalid config, especially
  // anything touching payment addresses or signing keys.
  // eslint-disable-next-line no-console
  console.error('❌ Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export const isProduction = env.NODE_ENV === 'production';

export const adminTelegramIds: Set<string> = new Set(
  env.ADMIN_TELEGRAM_IDS.split(',')
    .map((id) => id.trim())
    .filter(Boolean)
);

if (isProduction && env.KMS_PROVIDER === 'local-dev-only') {
  throw new Error(
    'Refusing to start in production with KMS_PROVIDER=local-dev-only. Configure a real signer (env-key/aws-kms/gcp-kms/vault).'
  );
}

// NOTE: intentionally a warning, not a hard crash. This env module is
// imported by all of bot/api/workers, but only the workers process
// actually signs/broadcasts distributions — the bot and admin API don't
// need a private key to run. Failing hard here would take down the whole
// deployment (including the admin panel you'd need to fix it from) just
// because the signer isn't configured yet. The signer itself
// (tokenDistributionService.getEvmSigner) still throws a clear error the
// moment something actually tries to use it without a key.
if (env.KMS_PROVIDER === 'env-key' && !env.DISTRIBUTION_WALLET_PRIVATE_KEY) {
  // eslint-disable-next-line no-console
  console.warn(
    '⚠️  KMS_PROVIDER=env-key but DISTRIBUTION_WALLET_PRIVATE_KEY is not set. ' +
      'The bot/API will still run, but token distribution will fail until you set it.'
  );
}
