import type { Express } from 'express';
import { Contract } from 'ethers';
import type { AppContext } from './bootstrap.js';

/**
 * GET /v1/erc8183/jobs — ERC-8183 jobs judged by the PennyHound evaluator, read straight from the chain.
 * Read-only: the gateway never creates or settles these jobs. Transaction links come from the deploy
 * script's record (deployments/<network>.json → erc8183.demo) when it has them.
 */
const ACP_ABI = [
  'function jobCounter() view returns (uint256)',
  'function getJob(uint256) view returns (tuple(uint256 id, address client, address provider, address evaluator, string description, uint256 budget, uint256 expiredAt, uint8 status, address hook))',
];
const EV_ABI = [
  'function bondOf(address) view returns (uint256)',
  'function reputation(address) view returns (tuple(uint64 completed, uint64 rejected, uint64 expired, uint128 slashed))',
  'function terms(uint256) view returns (tuple(address processor, uint256 circuitId, bytes8 sealedHash, uint32 quotedValue, uint32 tolerance, uint32 deadline, uint32 grace))',
];
const STATUS = ['open', 'funded', 'submitted', 'completed', 'rejected', 'expired'] as const;
const MAX_JOBS = 25;
const TTL_MS = 10_000;

let cache: { at: number; body: unknown } | null = null;

export function mountErc8183Routes(app: Express, ctx: AppContext) {
  app.get('/v1/erc8183/jobs', async (_req, res) => {
    const e = ctx.cfg.erc8183;
    if (!e) return res.json({ deployed: false });
    if (cache && Date.now() - cache.at < TTL_MS) return res.json(cache.body);
    const acp = new Contract(e.acp, ACP_ABI, ctx.settlement.provider);
    const ev = new Contract(e.evaluator, EV_ABI, ctx.settlement.provider);
    try {
      const count = Number(await acp.jobCounter());
      const ids = Array.from({ length: Math.min(count, MAX_JOBS) }, (_, i) => count - i);
      const txsById = new Map((e.demo?.jobs ?? []).map((j) => [j.jobId, j.txs]));
      const jobs = await Promise.all(
        ids.map(async (id) => {
          const j = await acp.getJob(id);
          const judged = j.evaluator.toLowerCase() === e.evaluator.toLowerCase();
          const t = judged ? await ev.terms(id).catch(() => null) : null;
          return {
            id: String(id),
            description: j.description as string,
            client: j.client as string,
            provider: j.provider as string,
            budget: j.budget.toString(),
            status: STATUS[Number(j.status)] ?? 'unknown',
            expiredAt: Number(j.expiredAt),
            judgedByPennyHound: judged,
            circuitId: t && t.processor !== '0x0000000000000000000000000000000000000000' ? t.circuitId.toString() : null,
            processor: t?.processor ?? null,
            txs: txsById.get(String(id)) ?? null,
          };
        }),
      );
      const providers = [...new Set(jobs.map((j) => j.provider).filter((p) => p !== '0x0000000000000000000000000000000000000000'))];
      const providerInfo = await Promise.all(
        providers.map(async (p) => {
          const [bond, r] = await Promise.all([ev.bondOf(p), ev.reputation(p)]);
          return {
            address: p,
            bond: bond.toString(),
            completed: Number(r.completed),
            rejected: Number(r.rejected),
            expired: Number(r.expired),
            slashed: r.slashed.toString(),
          };
        }),
      );
      const body = {
        deployed: true,
        acp: e.acp,
        evaluator: e.evaluator,
        feeBps: e.feeBps,
        total: count,
        token: { symbol: ctx.cfg.token.symbol, decimals: ctx.cfg.token.decimals },
        explorerUrl: ctx.cfg.explorerUrl || null,
        jobs,
        providers: providerInfo,
      };
      cache = { at: Date.now(), body };
      res.json(body);
    } catch (err) {
      res.status(502).json({ error: `could not read the ERC-8183 contracts: ${(err as Error).message.slice(0, 200)}` });
    }
  });
}
