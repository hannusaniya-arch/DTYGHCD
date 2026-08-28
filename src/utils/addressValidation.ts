import { ethers } from 'ethers';

export type NetworkType = 'BEP20' | 'TRC20' | 'ERC20';

/**
 * Validates a user-supplied wallet address format for the given network.
 * This is a FORMAT check only — it does not confirm the address is
 * reachable, funded, or actually controlled by the user. We deliberately
 * never ask for signatures/seed phrases to "prove" ownership; the bot's
 * job is only to know where to deliver tokens.
 */
export function isValidAddressForNetwork(address: string, network: NetworkType): boolean {
  const trimmed = address.trim();

  switch (network) {
    case 'BEP20':
    case 'ERC20':
      return ethers.isAddress(trimmed);

    case 'TRC20':
      // Base58Check TRON addresses start with 'T' and are 34 chars long.
      return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(trimmed);

    default:
      return false;
  }
}

export function normalizeAddress(address: string, network: NetworkType): string {
  const trimmed = address.trim();
  if (network === 'BEP20' || network === 'ERC20') {
    try {
      return ethers.getAddress(trimmed); // checksum-normalized
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}
