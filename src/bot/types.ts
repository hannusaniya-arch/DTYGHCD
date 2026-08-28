import type { Context } from 'telegraf';
import type { NetworkType } from '@prisma/client';

export interface AdminSessionState {
  awaiting?:
    | 'package_name'
    | 'package_price'
    | 'package_coin'
    | 'package_bonus'
    | 'coupon_code'
    | 'coupon_discount'
    | 'coupon_bonus'
    | 'coin_rate'
    | 'order_lookup';
  draft?: Record<string, string | number>;
}

export interface SessionState {
  pendingPurchase?: {
    packageId?: number;
    comboOfferId?: number;
    network?: NetworkType;
    couponCode?: string;
  };
  awaitingWalletAddress?: NetworkType;
  awaitingCouponCode?: boolean;
  awaitingSupportMessage?: boolean;
  // Namespaced separately from the customer-facing fields above so an
  // admin mid-purchase-as-a-customer and mid-package-creation-as-an-admin
  // never collide on the same session keys.
  admin?: AdminSessionState;
}

export interface BotContext extends Context {
  session: SessionState;
  dbUserId?: bigint;
  isAdmin?: boolean;
}
