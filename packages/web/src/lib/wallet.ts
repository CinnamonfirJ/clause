/**
 * Optional browser-wallet support (MetaMask, OKX Wallet, any EIP-1193 wallet).
 *   - Sign in: the wallet signs a one-time message. No transaction, no gas.
 *   - Add funds: approve + depositFor(agent wallet) on the deployment's chain (X Layer in production).
 * Customers without a wallet never need this: sign-up creates a managed wallet for them.
 */
import { BrowserProvider, Contract, parseUnits } from 'ethers';
import { CLAUSE_ESCROW_ABI } from '@clause/core';
import { api } from './api';
import { setSession, type Account } from './session';

export function hasWallet(): boolean {
  return typeof window !== 'undefined' && !!(window as any).ethereum;
}

function friendly(e: any): Error {
  if (e?.code === 'ACTION_REJECTED' || e?.code === 4001 || e?.info?.error?.code === 4001) return new Error('You cancelled the request in your wallet. Nothing happened.');
  return new Error(e?.shortMessage ?? e?.message ?? String(e));
}

async function provider() {
  if (!hasWallet()) throw new Error('No browser wallet found. Install MetaMask or OKX Wallet — or sign up without a wallet.');
  return new BrowserProvider((window as any).ethereum);
}

export async function connectAndSignIn(): Promise<{ account: Account; apiKey: string | null; welcomeCredit: { amount: string } | null }> {
  try {
    const p = await provider();
    await p.send('eth_requestAccounts', []);
    const signer = await p.getSigner();
    const address = await signer.getAddress();
    const { message } = await api<{ message: string }>('/v1/auth/wallet/challenge', { json: { address } });
    const signature = await signer.signMessage(message);
    const r = await api<{ account: Account; session: string; apiKey: string | null; welcomeCredit: { amount: string } | null }>('/v1/auth/wallet/verify', {
      json: { address, signature },
    });
    setSession(r.session);
    return r;
  } catch (e) {
    throw friendly(e);
  }
}

const ERC20 = ['function approve(address spender, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)', 'function balanceOf(address) view returns (uint256)'];

/** Move funds from the customer's own wallet into their PennyHound balance (credited to the managed agent wallet). */
export async function depositFromWallet(opts: { chainId: number; escrow: string; token: string; decimals: number; agentWallet: string; amount: string; onStep?: (s: string) => void }) {
  try {
    const p = await provider();
    await p.send('eth_requestAccounts', []);
    const net = await p.getNetwork();
    if (Number(net.chainId) !== opts.chainId) {
      opts.onStep?.('Switching your wallet to the right network…');
      await p.send('wallet_switchEthereumChain', [{ chainId: '0x' + opts.chainId.toString(16) }]);
    }
    const signer = await p.getSigner();
    const owner = await signer.getAddress();
    const amount = parseUnits(opts.amount, opts.decimals);
    const token = new Contract(opts.token, ERC20, signer);
    const have: bigint = await token.balanceOf(owner);
    if (have < amount) throw new Error('Your wallet does not hold enough of this token on this network.');
    if ((await token.allowance(owner, opts.escrow)) < amount) {
      opts.onStep?.('Approve the amount in your wallet (1 of 2)…');
      await (await token.approve(opts.escrow, amount)).wait();
    }
    opts.onStep?.('Confirm the deposit in your wallet (2 of 2)…');
    const escrow = new Contract(opts.escrow, CLAUSE_ESCROW_ABI as unknown as string[], signer);
    const rc = await (await escrow.depositFor(opts.agentWallet, opts.token, amount)).wait();
    return rc.hash as string;
  } catch (e) {
    throw friendly(e);
  }
}
