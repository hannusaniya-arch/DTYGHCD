import { ethers } from 'ethers';
import { logger } from '../../utils/logger';

// Minimal ERC20 ABI — just the Transfer event and decimals().
const ERC20_ABI = [
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'function decimals() view returns (uint8)',
];

export interface DetectedTransfer {
  txHash: string;
  from: string;
  to: string;
  amount: string; // human-readable, decimal-adjusted
  blockNumber: number;
  confirmations: number;
}

export class EvmUsdtScanner {
  private provider: ethers.JsonRpcProvider;
  private contract: ethers.Contract;
  private decimals: number | null = null;

  constructor(
    rpcUrl: string,
    private readonly usdtContractAddress: string
  ) {
    this.provider = new ethers.JsonRpcProvider(rpcUrl);
    this.contract = new ethers.Contract(usdtContractAddress, ERC20_ABI, this.provider);
  }

  private async getDecimals(): Promise<number> {
    if (this.decimals === null) {
      // TypeScript can't narrow a class field's type across an `await`
      // boundary (it could theoretically be reassigned elsewhere), so use
      // a local variable to get a concrete `number` back.
      const decimals: number = await this.contract.decimals();
      this.decimals = decimals;
      return decimals;
    }
    return this.decimals;
  }

  async getCurrentBlock(): Promise<number> {
    return this.provider.getBlockNumber();
  }

  /**
   * Scans a block range for USDT Transfer events landing on `toAddress`.
   * Callers should track the last scanned block themselves (e.g. in
   * SystemSetting) and pass an incrementing range on each poll to avoid
   * re-scanning the whole chain history.
   */
  async scanTransfersTo(
    toAddress: string,
    fromBlock: number,
    toBlock: number
  ): Promise<DetectedTransfer[]> {
    const decimals = await this.getDecimals();
    const currentBlock = await this.getCurrentBlock();

    const filter = this.contract.filters.Transfer(null, toAddress);
    const events = await this.contract.queryFilter(filter, fromBlock, toBlock);

    const transfers: DetectedTransfer[] = [];
    for (const event of events) {
      if (!('args' in event) || !event.args) continue;
      const [from, to, value] = event.args as unknown as [string, string, bigint];

      transfers.push({
        txHash: event.transactionHash,
        from,
        to,
        amount: ethers.formatUnits(value, decimals),
        blockNumber: event.blockNumber,
        confirmations: currentBlock - event.blockNumber + 1,
      });
    }

    logger.debug({ toAddress, fromBlock, toBlock, found: transfers.length }, 'evm scan complete');
    return transfers;
  }

  async getConfirmations(txHash: string): Promise<number> {
    const receipt = await this.provider.getTransactionReceipt(txHash);
    if (!receipt || receipt.status !== 1) return 0;
    const currentBlock = await this.getCurrentBlock();
    return currentBlock - receipt.blockNumber + 1;
  }
}
