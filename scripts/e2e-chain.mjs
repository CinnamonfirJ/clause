/**
 * Full-chain end-to-end: packages/gateway/test/pot.e2e.test.ts starts its own hardhat node, deploys
 * ClauseEscrow + NetlistProcessor, and drives every pot rule through the real gateway and seller.
 */
import { join } from 'node:path';
import { ROOT, runToEnd } from './lib.mjs';

try {
  await runToEnd('node', ['--import', 'tsx', '--test', 'test/pot.e2e.test.ts'], { cwd: join(ROOT, 'packages/gateway') });
  console.log('chain e2e passed');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
