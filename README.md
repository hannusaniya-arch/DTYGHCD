# Coin Sale Telegram Bot + Admin Panel

A Telegram bot and admin panel for selling a real cryptocurrency token for
USDT via Zeno Bank's hosted checkout, with automatic BEP20 token
distribution to the buyer's wallet.

This is a working, well-structured foundation — not a black-box "final"
system. Before handling real funds at scale, review **§6** below.

## 0. This deployment: BEP20-only, automatic distribution

Two defaults are baked in for this configuration:

- **Delivery network is BEP20-only.** The bot no longer asks buyers to pick
  a network for wallet registration or purchases — it's fixed to BEP20
  everywhere (`DELIVERY_NETWORK` in `src/bot/handlers/purchase.ts` and
  `wallet.ts`). ERC20/TRC20 code paths are still in the repo (harmless,
  unused) in case you want to re-enable them later.
- **Distribution is fully automatic out of the box** via `KMS_PROVIDER=env-key`
  — a single BEP20 hot wallet's private key read from
  `DISTRIBUTION_WALLET_PRIVATE_KEY` in your server environment. No KMS
  account needed to get running. Trade-off: that key can move funds the
  moment the process has it in memory, so keep this wallet funded with only
  what you need for near-term payouts, and load the value from your
  platform's secrets manager (not a committed `.env`) once you're live.
  Switch to `aws-kms` / `gcp-kms` / `vault` later if volume justifies it —
  see `getEvmSigner()` in `tokenDistributionService.ts`.

## 1. Architecture

Payment collection is handled by **Zeno Bank** (zenobank.io) — a hosted
crypto checkout gateway — rather than our own address-matching pipeline.
Token *distribution* of your own COIN to the buyer's wallet is still ours.

```
Telegram Bot (Telegraf) ──> Order Engine ──> Zeno Bank API (create checkout)
                                  │                    │
                                  │            buyer pays on Zeno's
                                  │            hosted page (any token/chain)
                                  │                    │
                                  │             Zeno webhook (signed) ──> Admin API
                                  │                                          │
                                  └──────────────< Order state machine <─────┘
                                                          │
                                             Token Distribution Service (KMS-signed)
                                                          │
                                                  Notification Service (Telegram)

PostgreSQL (Prisma) underlies all of the above.
Admin Panel (SPA) ──> Admin API (Express)
```

A legacy self-hosted path (`src/workers/evmMonitor.ts`, `tronMonitor.ts`,
`services/paymentVerificationService.ts`) is still in the repo and still
works if you ever want to run your own on-chain monitoring instead of Zeno
for a given order (`Order.paymentProvider = SELF_HOSTED`), but it is not
the default and isn't wired into the bot's purchase flow.

## 1a. Zeno Bank integration

- **Get credentials:** [dashboard.zenobank.io](https://dashboard.zenobank.io) → *Developer* → copy your API key (`sk_...`) into `ZENOBANK_API_KEY`.
- **Set up a webhook endpoint:** same *Developer* page → add an endpoint
  pointing at `https://<your-api-domain>/webhooks/zenobank`, subscribe to
  `checkout.completed`, `checkout.expired`, and `checkout.partially_paid`,
  then copy the **Signing Secret** (`whsec_...`) into `ZENOBANK_WEBHOOK_SECRET`.
- **Local dev:** expose your API with `ngrok http 4000` and point the
  dashboard webhook at the ngrok URL + `/webhooks/zenobank`.
- **Flow:** `orderService.createOrder()` calls
  `POST /api/v1/checkouts` with the package price in USD and stores the
  returned `checkoutUrl`; the bot sends that as a **Pay Now** button. The
  buyer picks whichever token/chain they like on Zeno's hosted page. Zeno's
  signed webhook (verified via `svix` in
  `src/services/zenobank/webhookHandler.ts`) then drives the order through
  `PAYMENT_CONFIRMED → TOKEN_DISTRIBUTION_PENDING`, and our own
  `tokenDistributionService` takes it from there to deliver COIN.
- **Partial payments:** Zeno credits partial payments to your store balance
  but does not auto-resolve the order — those are routed to
  `MANUAL_REVIEW` for an admin to decide (top up, partial-fulfill, or
  refund via the Zeno dashboard).
- **Idempotency:** every webhook delivery's `svix-id` is recorded in
  `WebhookEvent` before processing, so Zeno's at-least-once retries never
  double-process an order.

## 2. Project layout

```
prisma/schema.prisma        All tables: users, wallets, orders, payments,
                             blockchain_transactions, token_distributions,
                             packages, combos, coupons, referrals, admin, etc.
src/bot/                    Telegraf bot: menus, purchase flow, wallet
                             registration, transaction history, referral,
                             coupons, support — PLUS the admin menu
                             (handlers/admin/*), reachable via /admin from
                             an allow-listed Telegram account (see
                             ADMIN_TELEGRAM_IDS). Same bot, same token —
                             admin functions are just gated by ctx.isAdmin.
src/api/                    Admin REST API: auth (JWT + TOTP 2FA), coin/
                             network/payment-address settings, packages,
                             coupons, referral config, orders + manual
                             review, analytics.
src/services/                Order state machine, payment verification,
                             token distribution, referrals, notifications.
src/services/chain/         EVM (ethers.js) and TRON (TronGrid) on-chain
                             scanners.
src/workers/                Polling loops tying scanners to the
                             verification/distribution services.
src/admin-panel/public/     Static single-page admin UI (vanilla JS).
```

## 3. Order state machine

```
CREATED → PAYMENT_PENDING → PAYMENT_DETECTED → CONFIRMING →
PAYMENT_CONFIRMED → TOKEN_DISTRIBUTION_PENDING → TOKEN_DISTRIBUTED → COMPLETED
```

Failure branches: `PAYMENT_EXPIRED`, `PAYMENT_UNDERPAID`, `PAYMENT_OVERPAID`,
`WRONG_NETWORK`, `WRONG_TOKEN`, `DISTRIBUTION_FAILED`, `MANUAL_REVIEW`.

Transitions are enforced in `src/services/orderService.ts` via an explicit
allow-list (`ALLOWED_TRANSITIONS`) — an order can never jump straight to
`COMPLETED` without passing through real verification and distribution
steps.

## 4. Local setup

See **[RAILWAY_DEPLOY.md](./RAILWAY_DEPLOY.md)** for deploying this to Railway (recommended — one project, one service, one Postgres plugin, no juggling multiple services). Steps below are for running it locally first.

```bash
cp .env.example .env            # fill in bot token, JWT secret, Zeno API key + webhook secret,
                                 # DISTRIBUTION_WALLET_PRIVATE_KEY, and COIN_TOKEN_CONTRACT_ADDRESS
docker compose up -d            # starts local Postgres
npm install
npm run prisma:push             # creates tables directly from schema.prisma
npm run seed                    # seeds coin/package config, a super-admin, and BEP20 distribution config
npm run dev                     # runs EVERYTHING — API + admin panel + bot + workers — in one process, on :4000
ngrok http 4000                 # expose it, then point a Zeno dashboard webhook at <ngrok-url>/webhooks/zenobank
```

Open `http://localhost:4000/` for the admin panel, and message your bot on
Telegram — both are served by that same single `npm run dev` process.

(Prefer to run each piece as its own process instead? `npm run dev:api`,
`npm run dev:bot`, `npm run dev:workers`, `npm run dev:admin-panel` still
work individually — see the "Advanced" section of RAILWAY_DEPLOY.md.)

After `npm run seed`, check the terminal output — it prints your BEP20
distribution wallet address. Send it enough BNB (for gas) and enough of
your COIN token to cover near-term payouts before going live.

The seed script prints a default admin login — **change that password
immediately** and enable 2FA via `/auth/2fa/setup` + `/auth/2fa/enable`.

## 5. Admin-configurable, no code changes required

Everything the spec calls out as admin-editable is a database row, not a
constant in code: coin name/symbol/rate, starter package terms, per-network
payment addresses, package/combo definitions, coupons, referral percentages,
distribution wallet references. Changing the conversion rate only affects
*new* orders — existing orders keep the `rateSnapshot` captured at creation
time (see `createOrder`).

## 6. Before handling real funds — production hardening checklist

- [ ] **Key management.** `src/services/tokenDistributionService.ts` has a
      `getEvmSigner()` stub that intentionally throws unless
      `KMS_PROVIDER=local-dev-only` (blocked outside of `NODE_ENV=development`
      by `src/config/env.ts`). Wire in your real KMS/HSM SDK (AWS KMS, GCP
      KMS, Vault, Fireblocks, etc.) before enabling production distribution.
      Same for the TRON signer.
- [ ] **Webhook endpoint reliability.** `/webhooks/zenobank` must be
      publicly reachable over HTTPS with a stable domain before launch —
      Zeno retries on non-2xx (5s/5m/30m/2h/5h/10h) but a permanently
      unreachable endpoint means orders sit unresolved.
- [ ] **Zeno webhook secret rotation.** Treat `ZENOBANK_WEBHOOK_SECRET` and
      `ZENOBANK_API_KEY` like any other production credential — source them
      from your secrets manager, not `.env`.
- [ ] *(Only relevant if you enable the legacy self-hosted flow)* Point
      `BSC_RPC_URL` / `ETH_RPC_URL` at a paid, rate-limit-friendly provider
      and set `requiredConfirmations` per network to your risk tolerance.
- [ ] **Underpayment/overpayment rules.** The spec calls for admin-defined
      handling; the shipped behavior routes mismatches to `MANUAL_REVIEW`
      and exposes a `/orders/:orderNumber/resolve` endpoint. Decide your
      actual business rules (partial credit? auto-refund?) and encode them
      there.
- [ ] **Secrets.** `.env` must never be committed. In production, source
      `DATABASE_URL`, `JWT_SECRET`, and API keys from your platform's
      secrets manager, not a checked-in file.
- [ ] **Rate limiting & WAF.** The API ships with basic `express-rate-limit`
      rules; put a real WAF/CDN in front of both the bot's webhook endpoint
      (if used) and the admin API before launch.
- [ ] **Admin roles.** Review `AdminRole` usage in each route — tighten
      `requireRole(...)` calls to match your actual team structure.
- [ ] **Monitoring/alerting.** Wire `src/utils/logger.ts` output into your
      observability stack, and alert on `DISTRIBUTION_FAILED` /
      `MANUAL_REVIEW` orders — these represent real money that needs human
      attention.
- [ ] **Compliance.** Selling a token for USDT may trigger money-transmission,
      securities, or KYC/AML obligations depending on your jurisdiction and
      the token's structure — this repo is a technical implementation, not
      legal advice. Consult a lawyer before launch.

## 7. Security notes already built in

- Private keys are never stored in the database — only KMS references
  (`TokenDistributionConfig.kmsKeyReference`).
- The bot's wallet-registration flow only ever asks for a public address
  and explicitly tells users it will never ask for a seed phrase or private
  key.
- Every blockchain transaction is written to an immutable, uniquely
  constrained ledger (`BlockchainTransaction`) before being matched to an
  order, so re-scanning an overlapping block range can never double-credit
  a payment.
- Admin auth supports TOTP-based 2FA and role-based route guards; all admin
  mutations are written to `AdminLog` for audit purposes.
