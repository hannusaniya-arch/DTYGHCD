import { logger } from '../../utils/logger';
import type { DetectedTransfer } from './evmScanner';

interface TronGridTrc20TxResponse {
  data: Array<{
    transaction_id: string;
    token_info: { address: string; decimals: number; symbol: string };
    from: string;
    to: string;
    value: string;
    block_timestamp: number;
  }>;
}

/**
 * Scans TRC20 USDT transfers to a given address via the TronGrid REST API.
 * TronGrid already resolves transfers per-address, so unlike the EVM scanner
 * we don't need to manage our own block-range event filter — we page through
 * the account's recent TRC20 transfer history instead.
 */
export class TronUsdtScanner {
  constructor(
    private readonly fullNodeUrl: string,
    private readonly usdtContractAddress: string,
    private readonly apiKey: string
  ) {}

  async scanTransfersTo(toAddress: string, minTimestampMs: number): Promise<DetectedTransfer[]> {
    const url = new URL(`${this.fullNodeUrl}/v1/accounts/${toAddress}/transactions/trc20`);
    url.searchParams.set('only_to', 'true');
    url.searchParams.set('contract_address', this.usdtContractAddress);
    url.searchParams.set('min_timestamp', String(minTimestampMs));
    url.searchParams.set('limit', '50');

    const res = await fetch(url.toString(), {
      headers: this.apiKey ? { 'TRON-PRO-API-KEY': this.apiKey } : {},
    });

    if (!res.ok) {
      throw new Error(`TronGrid request failed: ${res.status} ${res.statusText}`);
    }

    const body = (await res.json()) as TronGridTrc20TxResponse;

    const transfers: DetectedTransfer[] = body.data.map((tx) => ({
      txHash: tx.transaction_id,
      from: tx.from,
      to: tx.to,
      amount: (Number(tx.value) / 10 ** tx.token_info.decimals).toString(),
      blockNumber: 0, // not returned by this endpoint; confirmed via getConfirmations
      confirmations: 0,
    }));

    logger.debug({ toAddress, found: transfers.length }, 'tron scan complete');
    return transfers;
  }

  /**
   * TRC20 finality is effectively probabilistic like other chains but with
   * very fast blocks (~3s). We treat a transaction as confirmed once it is
   * present and `confirmed` per TronGrid's transaction-info endpoint, plus
   * a small additional block buffer handled by the caller/network config.
   */
  async getConfirmations(txHash: string): Promise<number> {
    const url = `${this.fullNodeUrl}/wallet/gettransactioninfobyid`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiKey ? { 'TRON-PRO-API-KEY': this.apiKey } : {}),
      },
      body: JSON.stringify({ value: txHash }),
    });

    if (!res.ok) return 0;
    const info = (await res.json()) as { blockNumber?: number; result?: string };
    if (!info.blockNumber) return 0;

    const nowBlockRes = await fetch(`${this.fullNodeUrl}/wallet/getnowblock`, {
      headers: this.apiKey ? { 'TRON-PRO-API-KEY': this.apiKey } : {},
    });
    const nowBlock = (await nowBlockRes.json()) as { block_header: { raw_data: { number: number } } };

    return nowBlock.block_header.raw_data.number - info.blockNumber + 1;
  }
}
