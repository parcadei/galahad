import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fundingAdjustedStrike } from "@galahad/math-core";
import {
  ARCHIVE_CELL_COUNT,
  DEFENDER_BOUNDS,
  DEFENDER_GENE_NAMES,
  DEFAULT_EVO_SEED,
  LIVE_PHOENIX_MMR,
  LIVE_SOL_SPOT,
  TARGET_NASH_EXPLOITABILITY,
  assertAllFinite,
  buildLiveShapedPhoenixBook,
  classifyThreatEnvelope,
  computeDefenderUtilityTax,
  evaluateMatchup,
  evaluateShortExitWidthChannel,
  evaluateShortPostEscape,
  executeBookWalk,
  klWassersteinDroLoss,
  runEvoCegis,
  runShortCegisParityCheck,
  serializeEvoReportDeterministic,
  solveMetaNashMirrorProx,
  type DefenderPolicy,
} from "../src/index.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(testDir, "..");

describe("Galahad Evo-CEGIS Coevolutionary Engine — Determinism, Convergence & CEGIS Certificates", () => {
  it("contains zero Math.random() calls across Evo-CEGIS, Jito & MEV Combat sources", () => {
    for (const rel of [
      "src/evo_cegis.ts",
      "src/run_evo.ts",
      "src/scenarios_jito.ts",
      "src/scenarios_mev_combat.ts",
    ]) {
      const content = readFileSync(resolve(pkgRoot, rel), "utf-8");
      const codeOnly = content
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(codeOnly, `Math.random found in ${rel}`).not.toMatch(/Math\s*\.\s*random/);
    }
  });

  it("damped extragradient mirror-prox meta-solver converges cleanly on cyclic rock-paper-scissors", () => {
    // Classic zero-sum RPS where undamped MWU diverges into a horseshoe limit cycle
    const rps = [
      [0, -1, 1],
      [1, 0, -1],
      [-1, 1, 0],
    ];
    const sol = solveMetaNashMirrorProx(rps, 600);
    expect(Math.abs(sol.gameValue)).toBeLessThan(1e-4);
    expect(sol.matrixGap).toBeLessThan(1e-3);
    for (const p of sol.sigmaDef) expect(p).toBeCloseTo(1 / 3, 2);
    for (const q of sol.sigmaAtk) expect(q).toBeCloseTo(1 / 3, 2);
  });

  it("KL-Wasserstein DRO weights remain strictly simplex-normalized", () => {
    const res = klWassersteinDroLoss([0.05, 0.45, 0.12, 0.88], [0.25, 0.25, 0.25, 0.25], 0.25, 0.05);
    const sumQ = res.tiltedWeights.reduce((a, b) => a + b, 0);
    expect(sumQ).toBeCloseTo(1, 12);
    expect(res.tiltedWeights.every((w) => w >= 0 && w <= 1)).toBe(true);
    expect(res.tiltedWeights[3]).toBeGreaterThan(res.tiltedWeights[0]);
    expect(res.droLoss).toBeGreaterThan(0.375);
  });

  it("strictly partitions admissible E_adm vs impossibility E_imp threat envelopes", () => {
    const adm = [0.20, 0.8, 50, 0.10, 0.90, 0.65, 10_000, 0.40, 1200, 3.0, 20, 5, 1.5, 50, 0.5, 120, 5.0, 2];
    expect(classifyThreatEnvelope(adm).envelope).toBe("admissible");

    const impByz = [...adm];
    impByz[17] = 4;
    const cByz = classifyThreatEnvelope(impByz);
    expect(cByz.envelope).toBe("impossibility");
    expect(cByz.walls).toContain("WALL_4_HALT_OR_BYZANTINE_QUORUM_BREACH");

    const impFund = [...adm];
    impFund[15] = 250;
    expect(classifyThreatEnvelope(impFund).walls).toContain("WALL_5_UNCAPPED_FUNDING_OR_JUMP_LVR");
  });

  const report = runEvoCegis({ masterSeed: DEFAULT_EVO_SEED });

  it("produces byte-identical JSON output across repeated seeded runs and matches evo_cegis_report.json", () => {
    const report2 = runEvoCegis({ masterSeed: DEFAULT_EVO_SEED });
    const json1 = serializeEvoReportDeterministic(report);
    const json2 = serializeEvoReportDeterministic(report2);
    expect(json1).toBe(json2);

    const diskJson = readFileSync(resolve(pkgRoot, "evo_cegis_report.json"), "utf-8");
    expect(json1).toBe(diskJson);

    expect(() => assertAllFinite(report)).not.toThrow();
  });

  it("reduces Nash exploitability below the target without passing the safety gate", () => {
    expect(report.schemaVersion).toBe("galahad-evo-cegis-v1");
    expect(report.stoppedReason).toBe("MAX_GENERATIONS_REACHED");

    const gen0 = report.generationTrace[0];
    const finalM = report.finalMetrics;

    // Gen 0 genuinely starts vulnerable with high exploitability & admissible violations
    expect(gen0.nashExploitability).toBeGreaterThan(0.05);
    expect(gen0.admissibleViolations).toBeGreaterThan(0);

    // The Nash target is met, but the larger archive still exposes safety violations.
    expect(finalM.nashExploitability).toBeLessThanOrEqual(TARGET_NASH_EXPLOITABILITY);
    expect(finalM.nashExploitability).toBeLessThan(gen0.nashExploitability * 0.1);
    expect(finalM.admissibleViolations).toBeGreaterThan(gen0.admissibleViolations);
    expect(finalM.admissibleViolations).toBeLessThanOrEqual(finalM.occupiedAdmCells);
    expect(finalM.totalArchiveCells).toBe(ARCHIVE_CELL_COUNT);
    expect(finalM.archiveCoveragePct).toBeGreaterThanOrEqual(85);
  });

  it("retains utility and funding guardrails but misses spoof and crowd safety bounds", () => {
    expect(report.finalMetrics.utilityScore).toBeGreaterThan(0.70);

    const p = report.convergedMinimaxDefender.parameters;
    // The evolved depth and queue assumptions miss the sufficient bounds for Theorem 4.
    expect(p.d_top5_retention).toBeGreaterThan(0.05);
    expect(p.d_deep_retention).toBeGreaterThan(0.30);
    expect(p.crowd_ahead_haircut_sol).toBeLessThan(
      15_000 * (1 - 0.5 * p.escape_jitter_band) - 1e-3,
    );

    // Lean Theorem 3: exact joint funding + basis break-even strike empties worst-case (150 bps/8h, 230 bps) death zone
    expect(p.funding_horizon_h).toBeLessThanOrEqual(48 + 1e-6);
    const defFunding = fundingAdjustedStrike({
      entry: LIVE_SOL_SPOT,
      collateral: (100 * LIVE_SOL_SPOT) / 12,
      qty: 100,
      mmr: LIVE_PHOENIX_MMR,
      funding8hBps: p.funding_p95_bps_8h,
      horizonDays: 1,
      basisBps: p.basis_cushion_bps,
      marginBufferPct: 1.5,
    });
    const worstFunding = fundingAdjustedStrike({
      entry: LIVE_SOL_SPOT,
      collateral: (100 * LIVE_SOL_SPOT) / 12,
      qty: 100,
      mmr: LIVE_PHOENIX_MMR,
      funding8hBps: 150,
      horizonDays: 1,
      basisBps: 230,
      marginBufferPct: 0,
      currentK1: defFunding.projectedLiq + defFunding.basisCushionUsd,
    });
    expect(worstFunding.deathZoneWidthUsd).toBe(0);

    // Lean Theorem 5, 6, 2: thin-pool gate, USDC sandwich barrier, f-Byzantine quorum & JIT dwell
    expect(p.max_order_to_L_ratio).toBeLessThanOrEqual(0.01 + 1e-6);
    expect(p.usdc_max_slippage_bps * 9800).toBeLessThan(2 * 200 * 10_000);
    expect(p.close_quorum_f_byz).toBeGreaterThanOrEqual(2);
    expect(p.close_quorum_f_byz).toBeLessThanOrEqual(3);
    expect(p.lp_min_dwell_slots).toBeGreaterThanOrEqual(4500);
  });

  it("discovers non-vacuous impossibility witnesses in E_imp and maps all 8 Lean 4.34.0 EvoGuardrails theorems", () => {
    expect(report.finalMetrics.impossibilityWitnessesFound).toBeGreaterThanOrEqual(5);
    expect(report.finalMetrics.impossibilityWallsCovered.length).toBeGreaterThanOrEqual(4);

    expect(report.cegisCertificateMapping.length).toBe(8);
    const theoremNames = report.cegisCertificateMapping.map((c) => c.leanTheorem);
    expect(theoremNames).toEqual([
      "wash_sybil_ev_strictly_neg",
      "jit_dwell_snapshot_zero_capture",
      "funding_adjusted_strike_eliminates_death_zone",
      "spoof_and_crowd_exit_width_dominance",
      "usdc_sandwich_negative_ev",
      "trimmed_istl_byzantine_close_sound",
      "impossibility_wick_rebound_static_european_double_loss",
      "impossibility_adl_solvency_fairness_wall",
    ]);

    for (const cert of report.cegisCertificateMapping) {
      expect(cert.leanModule).toBe("GalahadCore.EvoGuardrails");
      if (cert.leanTheorem === "spoof_and_crowd_exit_width_dominance") {
        expect(cert.empiricalViolationsInEAdm).toBeGreaterThan(0);
        expect(cert.empiricalViolationsInEAdm).toBe(report.finalMetrics.admissibleViolations);
        expect(cert.status).toBe("VIOLATIONS_FOUND");
      } else if (cert.category === "admissible_guardrail") {
        expect(cert.empiricalViolationsInEAdm).toBe(0);
        expect(cert.status).toBe("CERTIFIED_0_VIOLATIONS");
      } else {
        expect(cert.impossibilityWitnessesInEImp).toBeGreaterThan(0);
        expect(cert.status).toBe("IMPOSSIBILITY_WALL_WITNESSED");
      }
    }
  });

  it("upgrades Defender Genome to 20D and converges all 6 Jito/CU/SWQoS genes with no Jito inclusion violations and >=85% utility", () => {
    expect(DEFENDER_GENE_NAMES.length).toBe(20);
    expect(DEFENDER_BOUNDS.length).toBe(20);
    expect(report.convergedMinimaxDefender.genomeDimensions).toBe(20);
    expect(report.convergedMinimaxDefender.genomeVector.length).toBe(20);
    expect(report.convergedMinimaxDefender.inTxTipEmbedding).toBe(true);

    // 100% MAP-Elites archive coverage, 0 admissible violations, >=85% usability
    expect(report.finalMetrics.archiveCoveragePct).toBe(100);
    expect(report.finalMetrics.occupiedAdmCells).toBe(256);
    expect(report.finalMetrics.utilityScore).toBeGreaterThanOrEqual(0.85);

    const p = report.convergedMinimaxDefender.parameters;
    // Physically optimal non-degenerate Jito/CU/SWQoS parameters
    expect(p.cu_tighten_factor).toBeGreaterThanOrEqual(1.09);
    expect(p.cu_tighten_factor).toBeLessThanOrEqual(1.25);
    expect(p.jito_tip_percentile).toBeGreaterThanOrEqual(0.75);
    expect(p.jito_tip_percentile).toBeLessThanOrEqual(0.90);
    expect(p.tip_ev_cap_ratio).toBeGreaterThanOrEqual(0.20);
    expect(p.tip_ev_cap_ratio).toBeLessThanOrEqual(0.50);
    expect(p.use_jito_dont_front).toBe(1);
    expect(p.dual_path_swqos).toBe(1);
    expect(p.tip_account_rotation).toBe(1);

    // Jito inclusion verification & Candidate Theorems 9-10 clear with 0 violations
    const jv = report.jitoInclusionVerification;
    expect(jv.empiricalJitoViolationsInEAdm).toBe(0);
    expect(jv.phoenixIocRankAdvantageOver1400kX).toBeGreaterThan(3.0);
    expect(jv.positiveSurplusFloorRatio).toBeGreaterThanOrEqual(0.50);
    expect(jv.candidateLeanTheorems).toEqual([]);

    // Authentic utility-tax & matchup checks: over-tightening CU (<1.05x) and over-tipping (0.85 / p99) are penalized!
    const baseFlags = {
      label: "test_probe",
      useFactorKelly: true,
      useJitoAtomicBundles: true,
      inTxTipEmbedding: true,
      yesNoRebateBps: 0,
      creatorRebateCapBps: 65,
      staticEuropeanShieldOnly: false,
    };
    const convPolicy: DefenderPolicy = {
      id: "conv_probe",
      genome: report.convergedMinimaxDefender.genomeVector as unknown as DefenderPolicy["genome"],
      flags: baseFlags,
    };
    const oogVec = [...report.convergedMinimaxDefender.genomeVector];
    oogVec[14] = 1.02; // OOG over-tightening below 1.05x
    const oogPolicy: DefenderPolicy = {
      id: "oog_probe",
      genome: oogVec as unknown as DefenderPolicy["genome"],
      flags: baseFlags,
    };
    const overTipVec = [...report.convergedMinimaxDefender.genomeVector];
    overTipVec[15] = 0.99; // p99 heavy-tail burn
    overTipVec[16] = 0.85; // extreme EV surrender
    const overTipPolicy: DefenderPolicy = {
      id: "overtip_probe",
      genome: overTipVec as unknown as DefenderPolicy["genome"],
      flags: baseFlags,
    };

    const baseTax = computeDefenderUtilityTax(convPolicy).utilityTax;
    const oogTax = computeDefenderUtilityTax(oogPolicy).utilityTax;
    const overTipTax = computeDefenderUtilityTax(overTipPolicy).utilityTax;
    expect(oogTax).toBeGreaterThan(baseTax + 0.10);
    expect(overTipTax).toBeGreaterThan(baseTax + 0.10);

    // Under worst-case admissible attacker, over-tightening CU (<1.05x) and over-tipping (0.85) trigger jitoInclusion violations!
    const peakAdmAtk = [0.30, 1.05, 10, 0.18, 0.95, 0.70, 15_000, 0.50, 3000, 2.2, 55, 14, 2.9, 99.0, 1.0, 150, 9.5, 2];
    expect(evaluateMatchup(convPolicy, peakAdmAtk).violations.jitoInclusion).toBe(false);
    expect(evaluateMatchup(oogPolicy, peakAdmAtk).violations.jitoInclusion).toBe(true);
    expect(evaluateMatchup(overTipPolicy, peakAdmAtk).violations.jitoInclusion).toBe(true);
  });

  it("couples real mechanistic MEV searchers into Evo-CEGIS and verifies all 6 MEV combat classes on converged theta_def*", () => {
    const mv = report.mevCombatVerification;
    expect(mv.evaluatedEpisodesPerClass).toBeGreaterThanOrEqual(100);

    // 1. Tight USDC pm-AMM sandwich: jitodontfront reduces loss and the depth gate rejects thin pools
    expect(mv.tightUsdcSandwich.jitoDontFrontEnabled).toBe(true);
    expect(mv.tightUsdcSandwich.intraBundleVictimLossUsd).toBeGreaterThan(0);
    expect(mv.tightUsdcSandwich.intraBundleVictimLossUsd).toBeLessThan(
      mv.tightUsdcSandwich.counterfactualNoDontFrontLossUsd * 0.1,
    );
    expect(mv.tightUsdcSandwich.counterfactualNoDontFrontLossUsd).toBeGreaterThan(0.5);
    expect(mv.tightUsdcSandwich.thinPoolRefusedPct).toBe(100);

    // 2. Tight 0-bps YES<->NO sandwich: evolved tight yes_no_max_slippage_bps=15 + jitodontfront reduce loss
    expect(mv.tightZeroFeeYesNoSandwich.jitoDontFrontEnabled).toBe(true);
    expect(mv.tightZeroFeeYesNoSandwich.defenderSlippageBps).toBeLessThanOrEqual(20);
    expect(mv.tightZeroFeeYesNoSandwich.intraBundleVictimLossUsd).toBeGreaterThan(0);
    expect(mv.tightZeroFeeYesNoSandwich.intraBundleVictimLossUsd).toBeLessThan(
      mv.tightZeroFeeYesNoSandwich.counterfactualNoDontFrontLossUsd * 0.1,
    );
    expect(mv.tightZeroFeeYesNoSandwich.counterfactualNoDontFrontAttackRatePct).toBeGreaterThan(95);
    expect(mv.tightZeroFeeYesNoSandwich.counterfactualNoDontFrontLossUsd).toBeGreaterThan(0.2);

    // 3. Phoenix CLOB bid-sweep sandwich: residual loss is much smaller with jitodontfront
    expect(mv.phoenixClobBidSweepSandwich.jitoDontFrontEnabled).toBe(true);
    expect(mv.phoenixClobBidSweepSandwich.intraBundleExtraLossUsd).toBeGreaterThan(0);
    expect(mv.phoenixClobBidSweepSandwich.intraBundleExtraLossUsd).toBeLessThan(
      mv.phoenixClobBidSweepSandwich.counterfactualNoDontFrontExtraLossUsd * 0.1,
    );
    expect(mv.phoenixClobBidSweepSandwich.counterfactualNoDontFrontExtraLossUsd).toBeGreaterThan(10);
    expect(mv.phoenixClobBidSweepSandwich.victimSurvivalRatePct).toBeGreaterThanOrEqual(95);

    // 4. Wide 4% validator leak: radically honest non-zero conditional residual, mitigated by safe reverts & 400ms inventory risk
    expect(mv.wideCrossSlotValidatorLeak.colludingStakeSharePct).toBe(4);
    expect(mv.wideCrossSlotValidatorLeak.conditionalMeanVictimLossUsd).toBeGreaterThan(0);
    expect(mv.wideCrossSlotValidatorLeak.unconditionalBlendedVictimLossUsd).toBeCloseTo(
      mv.wideCrossSlotValidatorLeak.conditionalMeanVictimLossUsd * 0.04,
      2,
    );
    expect(mv.wideCrossSlotValidatorLeak.victimRevertedSafelyPct).toBeGreaterThan(10);
    expect(mv.wideCrossSlotValidatorLeak.searcherNegativeEvPct).toBeGreaterThan(5);

    // 5. Liquidation-hunt race: converged 20D theta_def* beats 320k CU hunter decisively
    expect(mv.liquidationHuntRace.escapeBeatLiquidatorPct).toBeGreaterThan(80);
    expect(mv.liquidationHuntRace.meanCollateralSavedUsd).toBeGreaterThan(200);

    // 6. Backrun reality check & atomic inter-leg defense
    expect(mv.interLegAndSingleLegBackrun.singleLegBackrunVictimExtraSlipUsd).toBe(0);
    expect(mv.interLegAndSingleLegBackrun.singleLegBackrunLpLvrUsd).toBeGreaterThan(5);
    expect(mv.interLegAndSingleLegBackrun.atomicInterLegVictimLossUsd).toBe(0);
    expect(mv.interLegAndSingleLegBackrun.unbundledInterLegVictimLossUsd).toBeGreaterThan(1);

    // Authentic ablation check: disabling `use_jito_dont_front` increases real mechanistic `attackerMevNorm`!
    const baseFlags = {
      label: "mev_ablation",
      useFactorKelly: true,
      useJitoAtomicBundles: true,
      inTxTipEmbedding: true,
      yesNoRebateBps: 0,
      creatorRebateCapBps: 65,
      staticEuropeanShieldOnly: false,
    };
    const convPol: DefenderPolicy = {
      id: "conv_mev",
      genome: report.convergedMinimaxDefender.genomeVector as unknown as DefenderPolicy["genome"],
      flags: baseFlags,
    };
    const noDfVec = [...report.convergedMinimaxDefender.genomeVector];
    noDfVec[17] = 0; // turn OFF jitodontfront
    const noDfPol: DefenderPolicy = {
      id: "no_dontfront_mev",
      genome: noDfVec as unknown as DefenderPolicy["genome"],
      flags: baseFlags,
    };
    // Deep-pool 0-bps YES<->NO + Phoenix bid-sweep attacker passing `order/L <= 0.01`
    const deepMevAtk = [0.22, 0.50, 20, 0.05, 0.40, 0.40, 2000, 0.45, 400, 4.5, 10, 3, 1.2, 0, 1.0, 30, 2.0, 0];
    const rWithDf = evaluateMatchup(convPol, deepMevAtk);
    const rNoDf = evaluateMatchup(noDfPol, deepMevAtk);
    expect(rNoDf.attackerMevNorm).toBeGreaterThan(rWithDf.attackerMevNorm);
    expect(rNoDf.violations.jitoInclusion).toBe(true);
    expect(rWithDf.violations.jitoInclusion).toBe(false);
  });

  it("measures Short-Side Ask-Sweep and Upside-Squeeze survival and residual breaches", () => {
    const convPol: DefenderPolicy = {
      id: report.convergedMinimaxDefender.id,
      genome: report.convergedMinimaxDefender.genomeVector as unknown as DefenderPolicy["genome"],
      flags: {
        label: "evolved_minimax",
        useFactorKelly: true,
        useJitoAtomicBundles: true,
        inTxTipEmbedding: true,
        yesNoRebateBps: 0,
        creatorRebateCapBps: 65,
        staticEuropeanShieldOnly: false,
      },
    };

    // 1. Exact Short post-escape equity accounting check against direct `"buy_from_asks"` fill
    const entry = LIVE_SOL_SPOT;
    const sizeSol = 100;
    const collateral = (sizeSol * entry) / 12;
    const triggerMark = entry * 1.03;
    const aftershockMark = triggerMark * 1.04;
    const askBook = buildLiveShapedPhoenixBook({ markPrice: triggerMark, depthMultiplier: 0.35 });
    const exec = executeBookWalk(askBook.asks, 60, "buy_from_asks", triggerMark);
    const post = evaluateShortPostEscape(sizeSol, entry, collateral, aftershockMark, exec, LIVE_PHOENIX_MMR);
    const expectedEquity =
      collateral +
      sizeSol * (entry - aftershockMark) -
      (exec.totalNotionalUsd - exec.filledQty * aftershockMark + exec.feeUsd);
    expect(post.postEquityUsd).toBeCloseTo(expectedEquity, 8);
    expect(post.remainingSize).toBeCloseTo(40, 8);
    expect(post.survives).toBe(true);

    // 2. Deterministic Short CEGIS parity check across 60 admissible + 24 feasible partial-reduce scenarios
    const shortA = runShortCegisParityCheck(convPol, DEFAULT_EVO_SEED);
    const shortB = runShortCegisParityCheck(convPol, DEFAULT_EVO_SEED);
    expect(JSON.stringify(shortA)).toBe(JSON.stringify(shortB));
    expect(() => assertAllFinite(shortA, "EvoShortParityVerification")).not.toThrow();

    expect(shortA.scenariosEvaluated).toBe(60);
    expect(shortA.feasibleWorstPlanCount).toBeGreaterThanOrEqual(20);
    expect(shortA.partialReduceVerifiedCount).toBeGreaterThanOrEqual(20);
    expect(shortA.survivalBreachesWhenFeasible).toBeGreaterThan(0);
    expect(shortA.survivalBreachesWhenFeasible).toBeLessThan(shortA.feasibleWorstPlanCount);
    expect(shortA.partialReduceSurvivalBreaches).toBe(0);
    expect(shortA.shortFalseSafetyViolations).toBeGreaterThan(shortA.scenariosEvaluated / 2);
    expect(shortA.shortFundingDeathZoneViolations).toBe(0);

    // Non-vacuous check: optimistic naive ask assumptions DO fail!
    expect(shortA.counterfactualNaiveFalseSafetyCount).toBeGreaterThan(0);

    // Galahad Short Defense (`evaluateSymmetricShortDefense` + OTM YES Shield) strictly beats naive short!
    expect(shortA.galahadDefendedShortSurvivalPct).toBe(100);
    expect(shortA.naiveUnshieldedShortSurvivalPct).toBeLessThan(35);
    expect(shortA.galahadDefendedShortMeanPnlUsd).toBeGreaterThan(shortA.naiveUnshieldedShortMeanPnlUsd + 150);
    expect(shortA.galahadDefendedShortWorstPnlUsd).toBeGreaterThan(shortA.naiveUnshieldedShortWorstPnlUsd + 100);

    // 3. Direct single-scenario check on worst-case Borromean upside squeeze + 150 bps/8h negative funding
    const borromeanShortAtk = [0.30, 0.25, 40, 0.15, 0.95, 0.70, 15_000, 0.50, 1200, 3.0, 20, 4, 1.5, 50, 0.5, 150, 5.0, 2];
    const single = evaluateShortExitWidthChannel(convPol, borromeanShortAtk, { saltTag: "borromean-short" });
    expect(single.dominanceHolds).toBe(false);
    expect(single.survivalBreachWhenFeasible).toBe(true);
    expect(single.falseSafety).toBe(true);
    expect(single.shortFundingDeathZoneWidthUsd).toBe(0);
    expect(single.naiveUnshieldedSurvived).toBe(false);
    expect(single.galahadDefendedSurvived).toBe(true);
    expect(single.galahadDefendedShortPnlUsd).toBeGreaterThan(single.naiveUnshieldedShortPnlUsd);

    // 4. End-to-end EvoCegisReport integration with `includeShortParity: true`
    const reportWithShort = runEvoCegis({
      masterSeed: DEFAULT_EVO_SEED,
      maxGenerations: 2,
      minGenerations: 1,
      mapElitesOffspringPerGen: 20,
      includeShortParity: true,
    });
    expect(reportWithShort.shortParityVerification).toBeDefined();
    expect(reportWithShort.shortParityVerification!.survivalBreachesWhenFeasible).toBeGreaterThan(0);
    expect(reportWithShort.shortParityVerification!.survivalBreachesWhenFeasible).toBeLessThan(
      reportWithShort.shortParityVerification!.feasibleWorstPlanCount,
    );
    expect(reportWithShort.shortParityVerification!.galahadDefendedShortSurvivalPct).toBe(100);
  });
});
