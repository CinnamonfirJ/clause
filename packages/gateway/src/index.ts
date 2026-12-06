import { loadConfig, loadDotEnv } from './config.js';
import { createContext } from './bootstrap.js';
import { createApp } from './app.js';

loadDotEnv();
const cfg = loadConfig();
const ctx = await createContext(cfg);
const app = createApp(ctx);
ctx.crank.start(cfg.crankIntervalMs);

const server = app.listen(cfg.port, () => {
  console.log(`
  ┌─ PennyHound gateway ──────────────────────────────────────────
  │ chain         ${cfg.chainId}${cfg.chainId === 31337 ? ' (local hardhat node)' : cfg.chainId === 1952 ? ' (X Layer testnet)' : cfg.chainId === 196 ? ' (X Layer)' : ''} · ${cfg.rpcUrl}
  │ api           ${cfg.publicUrl}
  │ escrow        ${cfg.escrowAddress}  (chainId ${cfg.chainId})
  │ attester      ${ctx.attester.address}
  │ disputes      ${ctx.settlement.verdictSource}
  │ window        ${cfg.disputeWindow}s to confirm or dispute, then the seller is paid
  │ services      ${ctx.store.listServices().map((s) => `${s.id}:${s.template}`).join(' ')}
  │ crank         every ${cfg.crankIntervalMs}ms
  └───────────────────────────────────────────────────────────────`);
});

async function shutdown() {
  server.close();
  await ctx.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
