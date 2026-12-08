/**
 * CLI runner for the Galahad Evo-CEGIS Coevolutionary Adversarial Engine.
 * Executes deterministic MAP-Elites (256 cells) + PSRO (Mirror-Prox + KL-Wasserstein DRO)
 * coevolution, writes `evo_cegis_report.json`, and prints the Gen 0 -> G* convergence table.
 */

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_EVO_SEED,
  runEvoCegis,
  serializeEvoReportDeterministic,
} from "./evo_cegis.js";

function main(): void {
  const started = performance.now();
  const report = runEvoCegis({ masterSeed: DEFAULT_EVO_SEED });
  const elapsedMs = performance.now() - started;

  const serialized = serializeEvoReportDeterministic(report);
  const sha256 = createHash("sha256").update(serialized).digest("hex");

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = currentDir.endsWith("/dist/src")
    ? resolve(currentDir, "../..")
    : resolve(currentDir, "..");
  const outPath = resolve(packageRoot, "evo_cegis_report.json");
  writeFileSync(outPath, serialized, "utf-8");

  const tableRows = report.generationTrace.map((g) => ({
    Gen: g.generation,
    HoF: `${g.hofDefSize}x${g.hofAtkSize}`,
    eps_Nash: g.nashExploitability.toFixed(6),
    admViolations: g.admissibleViolations,
    maxAttackerEv: g.maxAttackerEv.toFixed(5),
    utilityScore: g.utilityScore.toFixed(4),
    archiveCoverage: `${g.archiveCoveragePct.toFixed(1)}% (${g.occupiedAdmCells}/256)`,
    impWitnesses: g.impossibilityWitnessesFound,
    gateStreak: g.consecutiveGatePasses,
  }));

  console.log("===========================================================================================");
  console.log(
    `GALAHAD EVO-CEGIS COEVOLUTIONARY ENGINE — seed=${report.masterSeed} | ${report.stoppedReason} @ Gen ${report.convergedGeneration}`,
  );
  console.log(`Runtime: ${elapsedMs.toFixed(1)} ms | Report: ${outPath}`);
  console.log(`SHA-256: ${sha256}`);
  console.log("===========================================================================================");
  console.table(tableRows);

  console.log("\n[CONVERGED MINIMAX DEFENDER theta_def*]");
  for (const [k, v] of Object.entries(report.convergedMinimaxDefender.parameters)) {
    console.log(`  ${k.padEnd(28)} = ${v}`);
  }

  console.log("\n[CEGIS -> LEAN 4.34.0 CERTIFICATE MAPPING (GalahadCore.EvoGuardrails)]");
  for (const cert of report.cegisCertificateMapping) {
    console.log(
      `  Thm ${cert.theoremIndex} | ${cert.leanModule}.${cert.leanTheorem} [${cert.status}] :: ${cert.convergedParameterSummary}`,
    );
  }

  console.log("\n[JITO / CU / SWQOS 20D INCLUSION VERIFICATION]");
  const jv = report.jitoInclusionVerification;
  console.log(
    `  Phoenix IOC CU Limit = ${jv.convergedPhoenixIocCuLimit} (${jv.phoenixIocRankAdvantageOver1400kX}x rank vs 1.4M) | Surplus Floor = ${jv.positiveSurplusFloorRatio} | E_adm Jito Violations = ${jv.empiricalJitoViolationsInEAdm}`,
  );
  for (const ct of jv.candidateLeanTheorems) {
    console.log(`  Cand Thm ${ct.theoremIndex} | ${ct.candidateName} [${ct.status}] :: ${ct.statementSummary}`);
  }

  console.log("\n[MECHANISTIC MEV COMBAT VERIFICATION (CONVERGED 20D theta_def*)]");
  const mv = report.mevCombatVerification;
  console.log(
    `  1. Tight USDC pm-AMM      : intra-bundle $${mv.tightUsdcSandwich.intraBundleVictimLossUsd} vs no-dontfront $${mv.tightUsdcSandwich.counterfactualNoDontFrontLossUsd} | thin refused ${mv.tightUsdcSandwich.thinPoolRefusedPct}%`,
  );
  console.log(
    `  2. Tight 0-bps YES<->NO   : intra-bundle $${mv.tightZeroFeeYesNoSandwich.intraBundleVictimLossUsd} vs no-dontfront $${mv.tightZeroFeeYesNoSandwich.counterfactualNoDontFrontLossUsd} (${mv.tightZeroFeeYesNoSandwich.counterfactualNoDontFrontAttackRatePct}% attacked)`,
  );
  console.log(
    `  3. Phoenix CLOB Bid-Sweep : intra-bundle $${mv.phoenixClobBidSweepSandwich.intraBundleExtraLossUsd} vs no-dontfront $${mv.phoenixClobBidSweepSandwich.counterfactualNoDontFrontExtraLossUsd} | surv ${mv.phoenixClobBidSweepSandwich.victimSurvivalRatePct}%`,
  );
  console.log(
    `  4. Wide 4% Validator Leak : cond $${mv.wideCrossSlotValidatorLeak.conditionalMeanVictimLossUsd} | uncond $${mv.wideCrossSlotValidatorLeak.unconditionalBlendedVictimLossUsd} | safe rev ${mv.wideCrossSlotValidatorLeak.victimRevertedSafelyPct}% | atk neg-EV ${mv.wideCrossSlotValidatorLeak.searcherNegativeEvPct}%`,
  );
  console.log(
    `  5. Liquidation-Hunt Race  : beat hunter ${mv.liquidationHuntRace.escapeBeatLiquidatorPct}% (${mv.liquidationHuntRace.defenderPhoenixIocCu} CU vs ${mv.liquidationHuntRace.hunterCu} CU) | saved $${mv.liquidationHuntRace.meanCollateralSavedUsd}`,
  );
  console.log(
    `  6. Backrun & Inter-Leg    : single-leg backrun victim $${mv.interLegAndSingleLegBackrun.singleLegBackrunVictimExtraSlipUsd} (LP LVR $${mv.interLegAndSingleLegBackrun.singleLegBackrunLpLvrUsd}) | atomic inter-leg $${mv.interLegAndSingleLegBackrun.atomicInterLegVictimLossUsd} vs unbundled $${mv.interLegAndSingleLegBackrun.unbundledInterLegVictimLossUsd}`,
  );

  console.log("\n[IMPOSSIBILITY WALLS WITNESSED IN E_imp]");
  for (const w of report.impossibilityAuditSummary) {
    console.log(
      `  Wall ${w.wall}: ${w.witnessCount} witness cell(s), example cell #${w.exampleCellIndex} (attackerEv=${w.exampleAttackerEv})`,
    );
  }
}

main();
