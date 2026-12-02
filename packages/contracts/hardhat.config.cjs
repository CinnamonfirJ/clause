require('@nomicfoundation/hardhat-ethers');
require('@nomicfoundation/hardhat-chai-matchers');

// The repo-root .env (same file the gateway reads). Real environment variables win.
const fs = require('fs');
const envFile = require('path').join(__dirname, '..', '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: '0.8.24',
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      // Conservative target until X Layer opcode support is confirmed (PRD §9). Partner/deployer to verify.
      evmVersion: 'paris',
    },
  },
  networks: {
    hardhat: { chainId: 31337 },
    localhost: { url: process.env.LOCAL_RPC_URL || 'http://127.0.0.1:8545', chainId: 31337 },
    xlayer: {
      url: process.env.XLAYER_RPC_URL || 'https://rpc.xlayer.tech',
      chainId: 196,
      accounts,
    },
    xlayerTestnet: {
      url: process.env.XLAYER_TESTNET_RPC_URL || 'https://testrpc.xlayer.tech/terigon',
      chainId: 1952,
      accounts,
    },
  },
  mocha: { timeout: 300000 },
};
