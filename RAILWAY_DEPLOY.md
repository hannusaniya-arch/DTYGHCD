# Deploying to Railway (single service — recommended)

Everything — the admin API, the admin panel (web dashboard), the Telegram
bot, and the background workers — now runs in **one process**
(`src/server.ts`). That means **one Railway service + one Postgres plugin**,
one Start Command, one set of environment variables. No juggling multiple
services.

## 1. Push to GitHub

Railway deploys from a GitHub repo — push this project there first if you
haven't already.

## 2. Create the project

1. [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub repo** → select your repo.
2. Railway creates one service automatically — that's the only app service you need.
3. In the same project, click **+ New** → **Database** → **Add PostgreSQL**. This gives you a `DATABASE_URL` you'll reference below — no copy/pasting needed.

That's it — **2 boxes total** in your Railway project: your app service, and Postgres.

## 3. Start Command

Open your app service → **Settings → Deploy**:

- **Start Command**: leave it **empty**, or explicitly set it to `npm start` — either works, since `npm start` is the default `package.json` script and now correctly points at the combined server (`prisma db push --accept-data-loss && node dist/server.js`). `db push` syncs the database schema straight from `schema.prisma` on every start — no separately-generated migration files to commit or keep in sync, which matters if you're managing this repo through GitHub's web UI rather than running Prisma commands locally.
- **Pre-deploy Command**: leave this **empty**. (A long-running process like a bot or server should never go here — this field is only for short commands that finish, like a migration. Our start command already runs the migration itself.)
- Build Command: leave on Railway's default (auto-detects `npm install && npm run build`).

## 4. Enable public networking

**Settings → Networking → Generate Domain**. This is what Zeno's webhook
and your own browser (for the admin panel) will both hit — on the SAME
domain, since everything is one process now. You'll get something like
`coinbot-production.up.railway.app`.

## 5. Environment variables

Set these on your one service (**Variables** tab):

```
DATABASE_URL=${{Postgres.DATABASE_URL}}
NODE_ENV=production

TELEGRAM_BOT_TOKEN=...
ADMIN_TELEGRAM_IDS=...                # comma-separated Telegram user IDs allowed to use /admin in the bot — get yours from @userinfobot
JWT_SECRET=...
ZENOBANK_API_KEY=...
ZENOBANK_WEBHOOK_SECRET=...
ZENOBANK_SUCCESS_REDIRECT_URL=https://t.me/your_bot_username

BSC_RPC_URL=https://bsc-dataseed.binance.org
BSC_USDT_CONTRACT=0x55d398326f99059fF775485246999027B3197955

DISTRIBUTION_WALLET_PRIVATE_KEY=...
COIN_TOKEN_CONTRACT_ADDRESS=...
KMS_PROVIDER=env-key
```

`PORT` is injected automatically by Railway — don't set it yourself.
`ADMIN_API_BASE_URL` / `ADMIN_PANEL_ORIGIN` are not needed in this
single-service setup — the admin panel and API share the same origin now.

## 6. Point Zeno's webhook at your live app

`dashboard.zenobank.io` → Developer → your webhook endpoint →
`https://<your-app-domain>/webhooks/zenobank`.

## 7. Seed the database once

```bash
railway login
railway link          # pick this project
railway run npm run seed
```

Copy the printed admin login and distribution wallet address from the
output. Open `https://<your-app-domain>/` in a browser — that's your admin
panel. Log in, change that password, enable 2FA.

## 8. Fund the distribution wallet

Send the printed BEP20 wallet address enough **BNB** (gas) and enough of
your **COIN** token to cover near-term payouts.

## 9. Try it

- Message your bot on Telegram — customer flows should work.
- Send `/admin` from an allow-listed Telegram account — the admin menu
  should appear.
- Open `https://<your-app-domain>/` in a browser — the admin panel dashboard
  should load and log in.

---

## Advanced: splitting into multiple services later

If you outgrow a single process (e.g. you want the bot to keep running even
while redeploying the API, or want independent scaling), each piece can
still run standalone: `npm run start:bot`, `npm run start:api`,
`npm run start:workers`, `npm run start:admin-panel`. Each of those files
still works when run directly — `src/server.ts` just imports and combines
them. This would mean going back to separate Railway services, each with
its own Start Command override, similar variables, plus
`ADMIN_API_BASE_URL` (on the `admin-panel` service, pointing at the `api`
service's public URL) and `ADMIN_PANEL_ORIGIN` (on `api`, for CORS). This is
optional — most deployments never need it.
