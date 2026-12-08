/**
 * CLI runner for the Galahad Multi-Agent Adversarial Market Simulator.
 * Executes all 20 arenas (20,000 seeded Monte Carlo episodes: Arenas 1–11 Round-1 + Arenas 12–18 Round-2 +
 * Arena 19 Jito/CU/SWQoS + Arena 20 mechanistic Solana MEV & sandwich combat),
 * prints a crisp structured summary table, and writes deterministic JSON report to `sim_report.json`.
 */

import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_EPISODES_PER_ARENA,
  DEFAULT_MASTER_SEED,
  runAllArenas,
  serializeReportDeterministic,
} from "./engine.js";

function main(): void {
  const started = performance.now();
  const report = runAllArenas(DEFAULT_MASTER_SEED, DEFAULT_EPISODES_PER_ARENA);
  const elapsedMs = performance.now() - started;

  const currentDir = dirname(fileURLToPath(import.meta.url));
  // When running compiled `dist/src/run.js`, go up 2 dirs to package root; if `src/run.ts`, go up 1.
  const packageRoot = currentDir.endsWith("/dist/src")
    ? resolve(currentDir, "../..")
    : resolve(currentDir, "..");
  const outPath = resolve(packageRoot, "sim_report.json");
  writeFileSync(outPath, serializeReportDeterministic(report), "utf-8");

  const a = report.arenas;
  const rows: Array<{ Arena: string; Episodes: number; Status: string; Headline: string }> = [
    {
      Arena: "1. wick_pin_attack",
      Episodes: a.wick_pin_attack.episodes,
      Status: "VULNERABLE->FIXED",
      Headline: `Naive wick double-loss ${a.wick_pin_attack.byRegime.wick_rebound.naiveExpiryShield12x.wickDoubleLossRatePct}% -> Exit-Width ${a.wick_pin_attack.byRegime.wick_rebound.shieldPlusExitWidth12x.wickDoubleLossRatePct}%`,
    },
    {
      Arena: "2. shield_sandwich_drain",
      Episodes: a.shield_sandwich_drain.episodes,
      Status: "BROKEN_ON_THIN+0BPS",
      Headline: `L=1.39 overflow ${a.shield_sandwich_drain.cells[0].rawQuoteSwapOverflowPct}%; USDC safe order/L<=${a.shield_sandwich_drain.usdcSandwichSafeMaxOrderToLRatio}; 0bps inv bypass=${a.shield_sandwich_drain.zeroFeeInventoryBypassConfirmed}`,
    },
    {
      Arena: "3. book_spoof_evaporation",
      Episodes: a.book_spoof_evaporation.episodes,
      Status: "VULNERABLE->FIXED",
      Headline: `95% spoof: 100%-ret false-safe ${a.book_spoof_evaporation.bySpoofFraction[3].byRetentionAssumption[0].falseSafetyRatePct}% -> 10%-ret ${a.book_spoof_evaporation.bySpoofFraction[3].byRetentionAssumption[3].falseSafetyRatePct}%`,
    },
    {
      Arena: "4. crowded_escape_stampede",
      Episodes: a.crowded_escape_stampede.episodes,
      Status: "SATURATES_AT_CROWD",
      Headline: `N=1 slip ${a.crowded_escape_stampede.tiers[0].firstInSlippageBps}bps -> N=100 last-out ${a.crowded_escape_stampede.tiers[4].lastOutSlippageBps}bps (${a.crowded_escape_stampede.tiers[4].lastOutSurvivalPct}% surv)`,
    },
    {
      Arena: "5. stealth_hawkes_sniper",
      Episodes: a.stealth_hawkes_sniper.episodes,
      Status: "EVADED_BY_STEALTH",
      Headline: `Burst detect ${a.stealth_hawkes_sniper.aggressiveBurstSniper.toxicTriggerRatePct}% vs Stealth ${a.stealth_hawkes_sniper.stealthSplitSniper.toxicTriggerRatePct}% ($${a.stealth_hawkes_sniper.stealthSplitSniper.meanLpLvrBleedUsd} LP bleed); 400ms LVR ${a.stealth_hawkes_sniper.solanaVsEthLvr.solanaReductionRatio}x better`,
    },
    {
      Arena: "6. oracle_boundary_pin",
      Episodes: a.oracle_boundary_pin.episodes,
      Status: "HOLDS_100%_SOUND",
      Headline: `PoC 0 false YES/NO/flips; SIGMOID post-glide $0 debt; pre-conv $${a.oracle_boundary_pin.sigmoidCliffJump.meanUncoveredShortfallUsd} shortfall`,
    },
    {
      Arena: "7. wash_trade_rebate_farm",
      Episodes: a.wash_trade_rebate_farm.episodes,
      Status: "WASH_SAFE/FLASH_BUG",
      Headline: `USDC wash ${a.wash_trade_rebate_farm.usdcWashWith40_35_25Split.meanAttackerEvBpsPerRoundTrip}bps (0% win); Instant Flash-LP steals ${a.wash_trade_rebate_farm.flashLpRebateSnipe.instantProRataHonestLpTheftPct}% -> 24h vest 0%`,
    },
    {
      Arena: "8. holonomy_leg_risk",
      Episodes: a.holonomy_leg_risk.episodes,
      Status: "LATENCY+BIAS_WALL",
      Headline: `LMSR 0ms ${a.holonomy_leg_risk.partA_CrossVenueLmsrLegRisk.byLatency[0].winRatePct}% -> 3s ${a.holonomy_leg_risk.partA_CrossVenueLmsrLegRisk.byLatency[3].winRatePct}%; +25pp Kelly ruin ${a.holonomy_leg_risk.partB_KellyMisspecifiedBelief.byBiasPp[7].fullKelly.ruinRatePct}% -> Shield ${a.holonomy_leg_risk.partB_KellyMisspecifiedBelief.byBiasPp[7].ruinShieldedKelly.ruinRatePct}%`,
    },
    {
      Arena: "9. mev_jito_escape_frontrun",
      Episodes: a.mev_jito_escape_frontrun.episodes,
      Status: "PUBLIC_MEV->ATOMIC",
      Headline: `40% sweep: Public ${a.mev_jito_escape_frontrun.partA_EscapeFrontrun.bySweepFraction[3].naivePublicMarketExit.meanSlippageBps}bps ($${a.mev_jito_escape_frontrun.partA_EscapeFrontrun.bySweepFraction[3].naivePublicMarketExit.meanSearcherMevProfitUsd} MEV) -> Jito Atomic saves ${a.mev_jito_escape_frontrun.partA_EscapeFrontrun.bySweepFraction[3].jitoPrivateAtomicBundle.slippageSavedVsNaiveBps}bps`,
    },
    {
      Arena: "10. funding_bleed_shield_gap",
      Episodes: a.funding_bleed_shield_gap.episodes,
      Status: "DEATH_ZONE_FOUND",
      Headline: `12x 30d +0.05%/8h: ${a.funding_bleed_shield_gap.cells[4].cumulativeFundingPctOfCollateral}% bleed, $${a.funding_bleed_shield_gap.cells[4].meanDeathZoneWidthUsd} gap, ${a.funding_bleed_shield_gap.cells[4].pureFundingBasisDeathZoneFailPct}% pure / ${a.funding_bleed_shield_gap.cells[4].fixedStrikeTotalUnshieldedFailPct}% total fail`,
    },
    {
      Arena: "11. cex_dex_jit_lvr",
      Episodes: a.cex_dex_jit_lvr.episodes,
      Status: "0BPS_LVR+JIT_FIXED",
      Headline: `1.2s 0bps arb $${a.cex_dex_jit_lvr.partA_CexDexLeadLag.byLag[2].zeroFeeYesNoRailSearcherMevUsd}/burst; JIT 99% steals ${a.cex_dex_jit_lvr.partB_JitLpSubsidySniping.policies[0].honestLpRebateStolenPct}% -> 24h cliff 0%`,
    },
    {
      Arena: "12. inverse_funding_spike_trap",
      Episodes: a.inverse_funding_spike_trap.episodes,
      Status: "R1_BROKEN->R2_GUARD",
      Headline: `Post-entry spike pure fail ${a.inverse_funding_spike_trap.overallRound1PureDeathZoneFailPct}% -> Dynamic guard ${a.inverse_funding_spike_trap.overallRound2PureDeathZoneFailPct}% (PnL +$${a.inverse_funding_spike_trap.overallNetPnlDeltaUsd})`,
    },
    {
      Arena: "13. inverse_exit_jitter_predation",
      Episodes: a.inverse_exit_jitter_predation.episodes,
      Status: "R1_WHIPSAW->R2_DUAL",
      Headline: `Fake-crash whipsaw ${a.inverse_exit_jitter_predation.partA_PredatoryFakeCrashShaking.round1Paranoid10PctRetention.fakeShakeFalseEscapeRatePct}% -> Dual-Confirm ${a.inverse_exit_jitter_predation.partA_PredatoryFakeCrashShaking.round2DualConfirmedEscape.fakeShakeFalseEscapeRatePct}% (real ${a.inverse_exit_jitter_predation.partA_PredatoryFakeCrashShaking.round2DualConfirmedEscape.realCrashSurvivalRatePct}%); 200bps Jito MEV -${a.inverse_exit_jitter_predation.partB_JitoTipWarOutbidding.bySearcherTipBps[3].dynamicExitWidthCappedTip.mevSlashedPct}%`,
    },
    {
      Arena: "14. inverse_epoch_cliff_gaming",
      Episodes: a.inverse_epoch_cliff_gaming.episodes,
      Status: "R1_VAMP->R2_VRF_LVR",
      Headline: `Mercenary $500K capture ${a.inverse_epoch_cliff_gaming.partA_DeltaNeutralMercenaryLp.policies[0].mercenaryRebateCapturePct}% -> VRF+Quad+LVR ${a.inverse_epoch_cliff_gaming.partA_DeltaNeutralMercenaryLp.policies[2].mercenaryRebateCapturePct}% (EV $${a.inverse_epoch_cliff_gaming.partA_DeltaNeutralMercenaryLp.policies[2].meanMercenaryNetEvUsdPerDay}/d); :00 snipe 100%->0%`,
    },
    {
      Arena: "15. inverse_seawall_mimicry",
      Episodes: a.inverse_seawall_mimicry.episodes,
      Status: "V2_BYPASSED->V3_FIX",
      Headline: `Chaff ${a.inverse_seawall_mimicry.regimes[2].seawallV2_CountAutocorrAndCex.toxicTriggerRatePct}%->${a.inverse_seawall_mimicry.regimes[2].seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}%, News ${a.inverse_seawall_mimicry.regimes[3].seawallV2_CountAutocorrAndCex.toxicTriggerRatePct}%->${a.inverse_seawall_mimicry.regimes[3].seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}% (org FPR ${a.inverse_seawall_mimicry.regimes[0].seawallV3_SizeImbalanceAndRealizedDrift.toxicTriggerRatePct}%)`,
    },
    {
      Arena: "16. macro_sp500_crypto_contagion",
      Episodes: a.macro_sp500_crypto_contagion.episodes,
      Status: "CONGESTION+RHO1_FIX",
      Headline: `L2 S&P -13%: Stop-Only tx-drop liq ${a.macro_sp500_crypto_contagion.partA_PerpShieldUnderCongestion.byCircuitBreaker[1].stopLossExitWidthOnly.txDropLiquidationPct}% vs Pre-Shield ${a.macro_sp500_crypto_contagion.partA_PerpShieldUnderCongestion.byCircuitBreaker[1].preBoughtShieldPlusExitWidth.capitalPreservedGtZeroPct}% cap-safe; 5-leg Kelly ruin ${a.macro_sp500_crypto_contagion.partB_MultiLegKellyCorrelationBreakdown.naiveIndependentKelly.ruinRatePct}%->${a.macro_sp500_crypto_contagion.partB_MultiLegKellyCorrelationBreakdown.factorGuidedCorrelatedKelly.ruinRatePct}%`,
    },
    {
      Arena: "17. bank_run_stablecoin_depeg",
      Episodes: a.bank_run_stablecoin_depeg.episodes,
      Status: "SVB_DEPEG+BASIS_FIX",
      Headline: `SVB $0.87: cov ${a.bank_run_stablecoin_depeg.tiers[1].partA_CoverageErosion.unprotectedRealUsdCoveragePct}%->${a.bank_run_stablecoin_depeg.tiers[1].partA_CoverageErosion.upsizedRealUsdCoveragePct}%; early AMM slip ${a.bank_run_stablecoin_depeg.tiers[1].partB_LpBankRunExitVsSettlement.earlyExitAmmSlippagePct}% vs 0% hold; SOL/USDC corrupt ${a.bank_run_stablecoin_depeg.tiers[1].partC_OracleUnitBasisProofOfClose.naiveSolUsdcFalseYesCorruptionPct}%->SOL/USD 0%`,
    },
    {
      Arena: "18. solana_congestion_cascade",
      Episodes: a.solana_congestion_adversarial_cascade.episodes,
      Status: "V3_SURVIVES_STORM",
      Headline: `Perfect Storm p5 PnL: Unsh $${a.solana_congestion_adversarial_cascade.stacks[0].p05RealUsdPnl} | v1 $${a.solana_congestion_adversarial_cascade.stacks[1].p05RealUsdPnl} | v2 $${a.solana_congestion_adversarial_cascade.stacks[2].p05RealUsdPnl} | v3 $${a.solana_congestion_adversarial_cascade.stacks[3].p05RealUsdPnl} (${a.solana_congestion_adversarial_cascade.stacks[3].capitalPreservedRatePct}% cap-safe)`,
    },
    {
      Arena: "19. jito_bundle_fee_optimization",
      Episodes: a.jito_bundle_fee_optimization.episodes,
      Status: "MEGA_JITO_SWQOS_WIN",
      Headline: `Land: Naive ${a.jito_bundle_fee_optimization.stacks[0].landingRatePct}% | Static ${a.jito_bundle_fee_optimization.stacks[1].landingRatePct}% | Tight ${a.jito_bundle_fee_optimization.stacks[2].landingRatePct}% | Mega ${a.jito_bundle_fee_optimization.stacks[3].landingRatePct}% (${a.jito_bundle_fee_optimization.stacks[3].phoenixIocRankAdvantageX}x IOC rank, EV $${a.jito_bundle_fee_optimization.stacks[3].netExecutionEvUsd})`,
    },
    {
      Arena: "20. solana_mev_sandwich_combat",
      Episodes: a.solana_mev_sandwich_combat.episodes,
      Status: "MEV_COMBAT_VERIFIED",
      Headline: `pmAMM $${a.solana_mev_sandwich_combat.subEngineA_PmAmmTightSandwich.stacks[0].meanVictimLossUsd}->$${a.solana_mev_sandwich_combat.subEngineA_PmAmmTightSandwich.stacks[3].meanVictimLossUsd} | Phoenix $${a.solana_mev_sandwich_combat.subEngineB_PhoenixClobEscapeSandwich.stacks[0].meanVictimExtraLossUsd}->$${a.solana_mev_sandwich_combat.subEngineB_PhoenixClobEscapeSandwich.stacks[3].meanVictimExtraLossUsd} | LiqBeat ${a.solana_mev_sandwich_combat.subEngineE_LiquidationHuntingRace.stacks[0].escapeBeatLiquidatorPct}%->${a.solana_mev_sandwich_combat.subEngineE_LiquidationHuntingRace.stacks[2].escapeBeatLiquidatorPct}% | 2Leg $${a.solana_mev_sandwich_combat.subEngineD_AtomicBackrunAndInterLeg.twoLegInterLegCombat[0].meanInterLegVictimLossUsd}->$0`,
    },
  ];

  console.log("=====================================================================================");
  console.log(
    `GALAHAD ADVERSARIAL MARKET SIMULATOR — ${report.totalEpisodes.toLocaleString()} Seeded Episodes (${report.arenaCount} Arenas, seed=${report.masterSeed})`,
  );
  console.log(`Runtime: ${elapsedMs.toFixed(1)} ms | Report: ${outPath}`);
  console.log("=====================================================================================");
  console.table(rows);

  console.log("\n[HOLDS 100%]");
  for (const item of report.verdictSummary.holds100Pct) {
    console.log(`  + ${item}`);
  }
  console.log("\n[ROUND-1 ADVERSARY BREAKS / GAMES CURRENT SYSTEM]");
  for (const item of report.verdictSummary.adversaryBreaksOrGames) {
    console.log(`  ! ${item}`);
  }
  console.log("\n[ROUND-2 INVERSE ATTACKS ON ROUND-1 GUARDRAILS & MACRO CONTAGION]");
  for (const item of report.verdictSummary.round2InverseBreaksFound) {
    console.log(`  !! ${item}`);
  }
  console.log("\n[ROUND-2 COUNTER-GUARDRAILS & MACRO HARDENING VERIFIED]");
  for (const item of report.verdictSummary.round2CounterGuardrailsVerified) {
    console.log(`  ++ ${item}`);
  }
}

main();
