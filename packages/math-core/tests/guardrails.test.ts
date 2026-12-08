import { describe, expect, it } from "vitest";
import * as m from "../src/index.js";

function makeLcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe("Round-2 / Evo-CEGIS Math-Core Guardrails", () => {
  describe("kelly.ts::optimizeFactorKelly", () => {
    it("recovers exact correlation-1 minimax allocation (2%/leg, 20% total, g >= +0.020136) on symmetric 10-leg portfolio", () => {
      const legs = Array.from({ length: 10 }, () => ({
        marketProb: 0.5,
        beliefProb: 0.6,
      }));
      const res = m.optimizeFactorKelly(legs, Array(10).fill(1.0), 0.05);
      expect(res.totalStake).toBeCloseTo(0.2, 6);
      expect(res.cashFraction).toBeCloseTo(0.8, 6);
      for (const f of res.fractions) {
        expect(f).toBeCloseTo(0.02, 5);
      }
      const exactFloor = 0.6 * Math.log(1.2) + 0.4 * Math.log(0.8);
      expect(res.growthLowerBound).toBeCloseTo(exactFloor, 7);
      expect(res.growthLowerBound).toBeGreaterThan(0.02);
      expect(res.growthLowerBound).toBeLessThanOrEqual(res.growthUpperBound);
    });

    it("reduces to optimizeIndependentKelly when all factor loadings are 0", () => {
      const legs = [
        { marketProb: 0.45, beliefProb: 0.53 },
        { marketProb: 0.52, beliefProb: 0.60 },
        { marketProb: 0.48, beliefProb: 0.55 },
      ];
      const indep = m.optimizeIndependentKelly(legs, 0.1);
      const zeroFactor = m.optimizeFactorKelly(legs, [0, 0, 0], 0.1);
      expect(zeroFactor.effectiveFactorWeight).toBe(0);
      expect(zeroFactor.objectiveGrowth).toBeCloseTo(indep.growth, 10);
      for (let i = 0; i < legs.length; i++) {
        expect(zeroFactor.fractions[i]).toBeCloseTo(indep.fractions[i], 7);
      }
    });

    it("eliminates correlated crash ruin (0% ruin under rho = 0.85..1.0) vs naive Independent Kelly", () => {
      const legs = [
        { marketProb: 0.46, beliefProb: 0.54 },
        { marketProb: 0.48, beliefProb: 0.56 },
        { marketProb: 0.50, beliefProb: 0.58 },
        { marketProb: 0.51, beliefProb: 0.59 },
        { marketProb: 0.52, beliefProb: 0.60 },
      ];
      const wCrash = 0.22;
      const crashBeliefs = [0.06, 0.06, 0.06, 0.06, 0.06];
      const calmBeliefs = legs.map(
        (l, i) => (l.beliefProb - wCrash * crashBeliefs[i]) / (1 - wCrash),
      );
      const regimes = [
        { weight: wCrash, beliefs: crashBeliefs },
        { weight: 1 - wCrash, beliefs: calmBeliefs },
      ];

      const naive = m.optimizeIndependentKelly(legs, 0.08);
      const naiveBounds = m.factorGrowthBounds(
        legs.map((l) => l.marketProb),
        naive.fractions,
        regimes,
      );
      expect(naiveBounds.growthLowerBound).toBeLessThan(0);

      const factorRegimeOpt = m.optimizeFactorKelly(legs, regimes, 0.08);
      const factorLoadingOpt = m.optimizeFactorKelly(
        legs,
        [0.85, 0.85, 0.85, 0.85, 0.85],
        0.08,
      );
      expect(factorRegimeOpt.growthLowerBound).toBeGreaterThan(0);
      expect(factorLoadingOpt.growthLowerBound).toBeGreaterThan(0);
      expect(factorRegimeOpt.totalStake).toBeLessThan(naive.fractions.reduce((a, b) => a + b, 0) * 0.5);

      // Deterministic Monte Carlo under S&P correlation-1 crash (rho = 1.0 in crash regime)
      const rand = makeLcg(20261207);
      let naiveRuins = 0;
      let regimeRuins = 0;
      let loadingRuins = 0;
      const episodes = 400;
      const rounds = 25;
      for (let ep = 0; ep < episodes; ep++) {
        let wNaive = 1000;
        let wRegime = 1000;
        let wLoading = 1000;
        for (let r = 0; r < rounds; r++) {
          const isCrash = rand() < wCrash;
          const uCommon = rand();
          const wins = legs.map((_, i) =>
            isCrash ? uCommon < crashBeliefs[i] : rand() < calmBeliefs[i],
          );
          const stepWealth = (w: number, fracs: number[]) => {
            let mult = 1 - fracs.reduce((s, f) => s + f, 0);
            for (let i = 0; i < legs.length; i++) {
              if (wins[i]) mult += fracs[i] / legs[i].marketProb;
            }
            return w * Math.max(1e-9, mult);
          };
          wNaive = stepWealth(wNaive, naive.fractions);
          wRegime = stepWealth(wRegime, factorRegimeOpt.fractions);
          wLoading = stepWealth(wLoading, factorLoadingOpt.fractions);
        }
        if (wNaive < 100) naiveRuins++;
        if (wRegime < 100) regimeRuins++;
        if (wLoading < 100) loadingRuins++;
      }
      expect(naiveRuins / episodes).toBeGreaterThan(0.2);
      expect(regimeRuins).toBe(0);
      expect(loadingRuins).toBe(0);
    });

    it("returns zero stake on zero-edge legs and rejects invalid domains", () => {
      const noEdge = m.optimizeFactorKelly(
        [
          { marketProb: 0.6, beliefProb: 0.5 },
          { marketProb: 0.5, beliefProb: 0.5 },
        ],
        [0.9, 0.9],
        0.1,
      );
      expect(noEdge.fractions).toEqual([0, 0]);
      expect(noEdge.growthLowerBound).toBe(0);
      expect(() => m.optimizeFactorKelly([], [0.5], 0.1)).toThrow(RangeError);
      expect(() =>
        m.optimizeFactorKelly([{ marketProb: 0.5, beliefProb: 0.6 }], [1.2], 0.1),
      ).toThrow(RangeError);
    });
  });

  describe("sigmoid.ts::fundingAdjustedStrike", () => {
    it("matches Arena 10 canonical funding bleed, death zone, and >=45% pre-trade rejection", () => {
      const entry = 61.47;
      const qty = 100;
      const collateral = (qty * entry) / 12; // $512.25
      const r = m.fundingAdjustedStrike({
        entry,
        collateral,
        qty,
        mmr: 0.02,
        funding8hBps: 5, // +0.05%/8h
        horizonDays: 30,
        basisBps: 150,
        marginBufferPct: 1.5,
      });
      expect(r.liq0).toBeCloseTo(57.49744898, 6);
      expect(r.bleedPct).toBeCloseTo(54.0, 2);
      expect(r.preTradeReject).toBe(true);
      expect(r.restrikeUrgent).toBe(true);
      expect(r.projectedLiq).toBeGreaterThan(60.3);
      expect(r.deathZoneWidthUsd).toBeGreaterThan(3.5);
      expect(r.recommendedK1).toBeGreaterThan(r.projectedLiq + r.basisCushionUsd);
    });

    it("approves calm bounded trades and clears Lean Theorem 3 death-zone invariant across admissible liquidations", () => {
      const entry = 61.47;
      const qty = 100;
      const collateral = 512.25;
      const mmr = 0.02;
      const guard = m.fundingAdjustedStrike({
        entry,
        collateral,
        qty,
        mmr,
        funding8hBps: 1.5,
        horizonDays: 7,
        basisBps: 150,
        marginBufferPct: 1.5,
      });
      expect(guard.preTradeReject).toBe(false);
      expect(guard.bleedPct).toBeLessThan(10);

      // Supplying currentK1 >= recommendedK1 clears restrikeUrgent and empties deathZoneWidthUsd
      const safe = m.fundingAdjustedStrike({
        entry,
        collateral,
        qty,
        mmr,
        funding8hBps: 1.5,
        horizonDays: 7,
        basisBps: 150,
        marginBufferPct: 1.5,
        currentK1: guard.recommendedK1,
      });
      expect(safe.deathZoneWidthUsd).toBe(0);
      expect(safe.restrikeUrgent).toBe(false);
      expect(safe.headroomPctOfEntry).toBeCloseTo(1.5, 10);

      // Lean Theorem 3 property test: for ANY admissible funding <= FMax and basis <= bAdv,
      // any liquidation event implies S_index <= recommendedK1 (noPayoff = 1).
      const rand = makeLcg(9910);
      for (let i = 0; i < 100; i++) {
        const F = rand() * guard.cumulativeFundingUsd;
        const bAdv = rand() * guard.basisCushionUsd;
        const liqAtF = (qty * entry - (collateral - F)) / (qty * (1 - mmr));
        const sMark = liqAtF - rand() * 0.5; // liquidated: sMark <= liqAtF
        const sIdx = sMark + bAdv;
        expect(sIdx).toBeLessThanOrEqual(guard.recommendedK1 + 1e-12);
      }
    });

    it("rejects invalid parameters", () => {
      expect(() =>
        m.fundingAdjustedStrike({
          entry: 0,
          collateral: 500,
          qty: 10,
          mmr: 0.02,
          funding8hBps: 5,
          horizonDays: 7,
        }),
      ).toThrow(RangeError);
      expect(() =>
        m.fundingAdjustedStrike({
          entry: 60,
          collateral: 500,
          qty: 10,
          mmr: 1,
          funding8hBps: 5,
          horizonDays: 7,
        }),
      ).toThrow(RangeError);
    });
  });

  describe("pmamm.ts::checkShieldPoolGuardrail", () => {
    it("refuses live thin $PREDICT pool (L=1.3946) and flags requiresJitoAtomic", () => {
      const thin = m.checkShieldPoolGuardrail({
        orderUsd: 60,
        liquidityL: 1.3946,
        feeBps: 200,
        maxSlippageBps: 100,
        isYesNoRail: false,
      });
      expect(thin.depthGatePassed).toBe(false);
      expect(thin.allowed).toBe(false);
      expect(thin.requiresJitoAtomic).toBe(true);
      expect(thin.reasons).toContain("order_to_L_ratio_exceeds_limit");
    });

    it("enforces exact Lean Theorem 5 algebraic USDC sandwich boundary at 408 vs 409 bps for 200 bps fee", () => {
      const safe408 = m.checkShieldPoolGuardrail({
        orderUsd: 50,
        liquidityL: 50_000,
        feeBps: 200,
        maxSlippageBps: 408,
        isYesNoRail: false,
      });
      expect(safe408.sandwichLhs).toBe(408 * 9800);
      expect(safe408.sandwichRhs).toBe(2 * 200 * 10_000);
      expect(safe408.usdcSandwichNegativeEv).toBe(true);
      expect(safe408.maxSafeUsdcSlippageBps).toBe(408);
      expect(safe408.allowed).toBe(true);
      expect(safe408.requiresJitoAtomic).toBe(true);

      const unsafe409 = m.checkShieldPoolGuardrail({
        orderUsd: 50,
        liquidityL: 50_000,
        feeBps: 200,
        maxSlippageBps: 409,
        isYesNoRail: false,
      });
      expect(unsafe409.usdcSandwichNegativeEv).toBe(false);
      expect(unsafe409.allowed).toBe(false);
      expect(unsafe409.reasons).toContain("usdc_sandwich_ev_not_negative");
    });

    it("flags requiresJitoAtomic strictly on all three clauses and handles 0-bps YES<->NO rail", () => {
      const publicOk = m.checkShieldPoolGuardrail({
        orderUsd: 50,
        liquidityL: 50_000, // ratio = 0.001 <= 0.0012
        feeBps: 200,
        maxSlippageBps: 19,
        isYesNoRail: false,
      });
      expect(publicOk.allowed).toBe(true);
      expect(publicOk.requiresJitoAtomic).toBe(false);

      const byRatio = m.checkShieldPoolGuardrail({
        orderUsd: 65,
        liquidityL: 50_000, // ratio = 0.0013 > 0.0012
        feeBps: 200,
        maxSlippageBps: 10,
        isYesNoRail: false,
      });
      expect(byRatio.allowed).toBe(true);
      expect(byRatio.requiresJitoAtomic).toBe(true);

      const bySlip = m.checkShieldPoolGuardrail({
        orderUsd: 10,
        liquidityL: 50_000,
        feeBps: 200,
        maxSlippageBps: 20,
        isYesNoRail: false,
      });
      expect(bySlip.requiresJitoAtomic).toBe(true);

      const yesNoTight = m.checkShieldPoolGuardrail({
        orderUsd: 50,
        liquidityL: 50_000,
        feeBps: 200,
        maxSlippageBps: 15,
        isYesNoRail: true,
      });
      expect(yesNoTight.effectiveFeeBps).toBe(0);
      expect(yesNoTight.usdcSandwichNegativeEv).toBe(false);
      expect(yesNoTight.requiresJitoAtomic).toBe(true);
      expect(yesNoTight.allowed).toBe(true);

      const yesNoLoose = m.checkShieldPoolGuardrail({
        orderUsd: 50,
        liquidityL: 50_000,
        feeBps: 0,
        maxSlippageBps: 80,
        isYesNoRail: true,
      });
      expect(yesNoLoose.allowed).toBe(false);
    });
  });

  describe("seawall.ts::evaluateByzantineProofOfClose", () => {
    it("reduces identically to evaluateProofOfClose when maxByzantineSlots = 0", () => {
      const samples = [
        { timestampMs: 1, price: 105, confidence: 1 },
        { timestampMs: 2, price: 103, confidence: 1 },
        { timestampMs: 3, price: 102, confidence: 1 },
      ];
      for (const strike of [100, 101, 104, 110]) {
        const raw = m.evaluateProofOfClose(strike, samples);
        const byz0 = m.evaluateByzantineProofOfClose(strike, samples, 0);
        expect(byz0.verdict).toBe(raw.verdict);
        expect(byz0.rhoLower).toBe(raw.rhoLower);
        expect(byz0.rhoUpper).toBe(raw.rhoUpper);
      }
    });

    it("blocks single-slot and f-slot close-banging from flipping YES -> NO while requiring n > 2*f", () => {
      const honest = Array.from({ length: 7 }, (_, i) => ({
        timestampMs: i + 1,
        price: 105,
        confidence: 1,
      }));
      // Bang 2 slots way below strike 100
      const banged2 = honest.map((s, i) =>
        i < 2 ? { ...s, price: 90, confidence: 1 } : s,
      );

      // Raw Box (f = 0) and f = 1 are both flipped to NO!
      expect(m.evaluateProofOfClose(100, banged2).verdict).toBe("NO");
      expect(m.evaluateByzantineProofOfClose(100, banged2, 1).verdict).toBe("NO");

      // f = 2 with n = 7 > 4 rejects the 2 banged outliers and preserves YES!
      const byz2 = m.evaluateByzantineProofOfClose(100, banged2, 2);
      expect(byz2.quorumMet).toBe(true);
      expect(byz2.verdict).toBe("YES");
      expect(byz2.certYesCount).toBe(5);
      expect(byz2.certNoCount).toBe(2);

      // Genuine crossing on f + 1 = 3 slots settles NO
      const genuine3 = honest.map((s, i) =>
        i < 3 ? { ...s, price: 98, confidence: 1 } : s,
      );
      expect(m.evaluateByzantineProofOfClose(100, genuine3, 2).verdict).toBe("NO");

      // Quorum not met when n <= 2*f -> safe INDETERMINATE
      const smallQuorum = m.evaluateByzantineProofOfClose(100, honest.slice(0, 4), 2);
      expect(smallQuorum.quorumMet).toBe(false);
      expect(smallQuorum.verdict).toBe("INDETERMINATE");
    });

    it("preserves exact SamplesWidened non-flip monotonicity across 200 randomized windows (Lean Theorem 6)", () => {
      const rand = makeLcg(7731);
      for (let trial = 0; trial < 200; trial++) {
        const f = Math.floor(rand() * 4); // 0..3
        const n = 2 * f + 1 + Math.floor(rand() * 6);
        const strike = 100;
        const xs = Array.from({ length: n }, (_, i) => ({
          timestampMs: i,
          price: 96 + Math.floor(rand() * 10),
          confidence: Math.floor(rand() * 3),
          missing: rand() < 0.08,
        }));
        const ys = xs.map((s) => ({
          ...s,
          confidence: s.confidence + Math.floor(rand() * 4),
          missing: s.missing || rand() < 0.15,
        }));
        const vx = m.evaluateByzantineProofOfClose(strike, xs, f).verdict;
        const vy = m.evaluateByzantineProofOfClose(strike, ys, f).verdict;
        if (vx === "YES") expect(vy).not.toBe("NO");
        if (vx === "NO") expect(vy).not.toBe("YES");
        if (vx === "INDETERMINATE") expect(vy).toBe("INDETERMINATE");
      }
    });
  });
});
