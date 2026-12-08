import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { createBusServer } from '../src/server.js';

it('serves the canonical audit receipt to the loopback terminal byte for byte', async () => {
  const { server, listen } = createBusServer();
  listen(0);
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback port');
    const origin = 'http://127.0.0.1:4173';
    const response = await fetch(`http://127.0.0.1:${address.port}/api/lean-receipt`, { headers: { origin } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    const canonical = await readFile(new URL('../../../lean/lean_audit_receipt.json', import.meta.url), 'utf8');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.equals(Buffer.from(canonical))).toBe(true);
    const receipt = JSON.parse(bytes.toString('utf8'));
    expect(receipt.theorems).toHaveLength(41);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

const canonicalUrl = new URL('../../../lean/lean_audit_receipt.json', import.meta.url);
it('keeps the offline web copy byte-identical to the canonical receipt', async () => {
  const canonical = await readFile(canonicalUrl);
  const offline = await readFile(new URL('../../../apps/web/public/lean_audit_receipt.json', import.meta.url));
  expect(offline.equals(canonical)).toBe(true);
});

it('states the fee accounting, positive-lot restriction, and utility hypothesis', async () => {
  const receipt = JSON.parse(await readFile(canonicalUrl, 'utf8'));
  const summaries = Object.fromEntries(receipt.theorems.map((t: {name: string; statementSummary: string}) => [t.name, t.statementSummary]));
  expect(summaries.pmamm_dao_fee_preserves_lp_reserve).toMatch(/daoFee \+ creatorFee <= grossIn.*totalAfter = totalBefore \+ grossIn.*grossIn - daoFee - creatorFee >= 0.*200 bps.*on-chain/);
  expect(summaries.range_weld_dominates_separate_legs).toMatch(/0 < q1; equal at q1 = 0/);
  expect(summaries.meister_kl_growth_lower_bound).toContain('LogPinskerBound u D scale');
});
