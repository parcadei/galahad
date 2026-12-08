module

public import GalahadSpec

/-!
# Immutable Specification Freeze (`FrozenSpecs`)

Proof-independent specification freeze: imports ONLY `GalahadSpec` (never
`GalahadCore`). Canonical `Prop` definitions freezing exact theorem statements
for all 41 public theorems across all 7 Galahad formal verification modules.

`Audit.lean` verifies compile-time definitional type equality
(`example : FrozenSpecs.<name>_spec := @GalahadCore.<Mod>.<name>`) so any
silent weakening or statement drift hard-fails elaboration.
-/

@[expose] public section

namespace FrozenSpecs

open GalahadCore

-- =============================================================================
-- Module 1: GalahadCore.RangeWeld
-- =============================================================================

def range_weld_payoff_identity_spec : Prop :=
  ∀ (K1 K2 S : Int), K1 < K2 →
    RangeWeld.yesPayoff K1 S + RangeWeld.noPayoff K2 S = 1 + RangeWeld.bandPayoff K1 K2 S

def farkas_dual_infeasibility_sound_spec : Prop :=
  ∀ {m n : Nat} (A : Fin m → Fin n → Int) (c : Fin n → Int)
    (floor y : Fin m → Int) (budget : Int),
    (∀ i, 0 ≤ y i) →
    (∀ j, sumFin m (fun i => y i * A i j) ≤ c j) →
    budget < sumFin m (fun i => y i * floor i) →
    ¬ ∃ x : Fin n → Int,
        (∀ j, 0 ≤ x j) ∧
        (∀ i, floor i ≤ sumFin n (fun j => A i j * x j)) ∧
        sumFin n (fun j => c j * x j) ≤ budget

def range_weld_dominates_cash_spec : Prop :=
  ∀ (K1 K2 S q scale costYes costNo : Int),
    K1 < K2 → 0 < q → 0 < scale → costYes + costNo < scale →
    q * (costYes + costNo) < q * scale ∧
    q * scale ≤ RangeWeld.weldPortfolioPayoff K1 K2 S q scale ∧
    (K1 < S ∧ S ≤ K2 → RangeWeld.weldPortfolioPayoff K1 K2 S q scale = 2 * q * scale)

def range_weld_dominates_separate_legs_spec : Prop :=
  ∀ (K1 K2 S q1 q2 scale costYes costNo bandCost : Int),
    K1 < K2 → q1 ≤ q2 → 0 < scale →
    costYes + costNo - scale < bandCost →
    RangeWeld.weldPortfolioPayoff K1 K2 S q1 scale ≤
      RangeWeld.weldPortfolioPayoff K1 K2 S q2 scale ∧
    (0 < q1 → q1 * (costYes + costNo - scale) < q1 * bandCost)

-- =============================================================================
-- Module 2: GalahadCore.SigmoidSolvency
-- =============================================================================

def long_mtm_telescopes_spec : Prop :=
  ∀ (C0 x p0 qMark outcome : Int),
    SigmoidSolvency.longTelescopedEquity C0 x p0 qMark outcome =
      SigmoidSolvency.longTerminalEquity C0 x p0 outcome

def naive_binary_perp_long_shortfall_spec : Prop :=
  ∀ (C0 x p0 L : Int),
    0 < x → 0 < p0 → 1 < L → C0 * L = x * p0 →
    0 < SigmoidSolvency.badDebt (SigmoidSolvency.longTerminalEquity C0 x p0 0)

def naive_binary_perp_short_shortfall_spec : Prop :=
  ∀ (C0 x p0 scale L : Int),
    0 < x → p0 < scale → 1 < L → C0 * L = x * (scale - p0) →
    0 < SigmoidSolvency.badDebt (SigmoidSolvency.shortTerminalEquity C0 x p0 scale)

def galahad_leverage_glidepath_hits_one_spec : Prop :=
  ∀ (maxLev s1 s2 : Nat),
    s1 ≤ s2 →
    SigmoidSolvency.leverageCap 0 maxLev = 1 ∧
    SigmoidSolvency.leverageCap s1 maxLev ≤ SigmoidSolvency.leverageCap s2 maxLev

def galahad_terminal_bad_debt_zero_spec : Prop :=
  ∀ (C0Long C0Short x p0 scale outcome : Int),
    0 ≤ x → 0 ≤ p0 → p0 ≤ scale →
    x * p0 ≤ C0Long → x * (scale - p0) ≤ C0Short →
    (outcome = 0 ∨ outcome = scale) →
    SigmoidSolvency.badDebt (SigmoidSolvency.longTerminalEquity C0Long x p0 outcome) = 0 ∧
    SigmoidSolvency.badDebt (SigmoidSolvency.shortTerminalEquity C0Short x p0 outcome) = 0

def bregman_reserve_inductive_nonneg_spec : Prop :=
  ∀ (events : List SigmoidSolvency.SettlementEvent) (r0 : Int),
    0 ≤ r0 → SigmoidSolvency.eventsGated r0 events →
    0 ≤ SigmoidSolvency.runReserve r0 events

-- =============================================================================
-- Module 3: GalahadCore.Holonomy
-- =============================================================================

def coherent_ladder_coboundary_zero_spec : Prop :=
  ∀ {k : Nat} (w : Fin k → Int) (E1 E2 : Fin k → Bool),
    (∀ s, 0 ≤ w s) →
    (∀ s, E2 s = true → E1 s = true) →
    Holonomy.coboundaryEnergy
      (Holonomy.ladderResidual (Holonomy.coherentProb w E1) (Holonomy.coherentProb w E2)) = 0

def coherent_exclusion_coboundary_zero_spec : Prop :=
  ∀ {k : Nat} (w : Fin k → Int) (E1 E2 : Fin k → Bool) (D : Int),
    (∀ s, 0 ≤ w s) →
    sumFin k w = D →
    (∀ s, ¬(E1 s = true ∧ E2 s = true)) →
    Holonomy.coboundaryEnergy
      (Holonomy.exclusionResidual D (Holonomy.coherentProb w E1) (Holonomy.coherentProb w E2)) = 0

def coherent_partition_coboundary_zero_spec : Prop :=
  ∀ {k m : Nat} (w : Fin k → Int) (P : Fin m → Fin k → Bool) (D : Int),
    sumFin k w = D →
    (∀ s, sumFin m (fun i => Holonomy.indicatorInt (P i s)) = 1) →
    Holonomy.partitionResidual D (fun i => Holonomy.coherentProb w (P i)) = 0

def dutch_book_certifies_incoherence_spec : Prop :=
  ∀ {k m : Nat} (E : Fin m → Fin k → Bool) (q t : Fin m → Int) (D : Int),
    0 < D →
    (∀ s : Fin k,
      sumFin m (fun i => t i * q i) <
        D * sumFin m (fun i => t i * Holonomy.indicatorInt (E i s))) →
    ¬ ∃ w : Fin k → Int,
        (∀ s, 0 ≤ w s) ∧ sumFin k w = D ∧ ∀ i, q i = Holonomy.coherentProb w (E i)

def borromean_three_way_obstruction_spec : Prop :=
  (∀ (i j : Fin 3), i ≠ j →
    Holonomy.exclusionResidual 100 (Holonomy.borromeanQuote i) (Holonomy.borromeanQuote j) = 0) ∧
  (∀ (s : Fin 4),
    sumFin 3 (fun i => Holonomy.borromeanTrade i * Holonomy.borromeanQuote i) + 20 ≤
      100 * sumFin 3 (fun i =>
        Holonomy.borromeanTrade i * Holonomy.indicatorInt (Holonomy.borromeanEvent i s))) ∧
  ¬ ∃ w : Fin 4 → Int,
      (∀ s, 0 ≤ w s) ∧ sumFin 4 w = 100 ∧
      ∀ i, Holonomy.borromeanQuote i = Holonomy.coherentProb w (Holonomy.borromeanEvent i)

-- =============================================================================
-- Module 4: GalahadCore.ProofOfClose
-- =============================================================================

def istl_yes_sound_spec : Prop :=
  ∀ (K : Int) (samples : List ProofOfClose.OracleSample),
    ProofOfClose.closeVerdict K samples = .yes →
    ∀ s ∈ samples, s.missing = false ∧
      ∀ trueP : Int, s.price - s.conf ≤ trueP → K < trueP

def istl_no_sound_spec : Prop :=
  ∀ (K : Int) (samples : List ProofOfClose.OracleSample),
    ProofOfClose.closeVerdict K samples = .no →
    ∃ s ∈ samples, s.missing = false ∧
      ∀ trueP : Int, trueP ≤ s.price + s.conf → trueP ≤ K

def istl_widening_never_flips_spec : Prop :=
  ∀ (K : Int) (xs ys : List ProofOfClose.OracleSample),
    ProofOfClose.SamplesWidened xs ys →
    (∀ s ∈ xs, 0 ≤ s.conf) →
    (ProofOfClose.closeVerdict K xs = .yes → ProofOfClose.closeVerdict K ys ≠ .no) ∧
    (ProofOfClose.closeVerdict K xs = .no → ProofOfClose.closeVerdict K ys ≠ .yes)

def istl_missing_sample_never_yes_spec : Prop :=
  ∀ (K : Int) (samples : List ProofOfClose.OracleSample) (s : ProofOfClose.OracleSample),
    s ∈ samples → s.missing = true →
    ProofOfClose.closeVerdict K samples ≠ .yes

-- =============================================================================
-- Module 5: GalahadCore.ExitWidth
-- =============================================================================

def sorted_bid_walk_nondecreasing_slippage_spec : Prop :=
  ∀ (pBench : Int) (book : List ExitWidth.BidLevel) (q1 q2 : Int),
    (∀ l ∈ book, l.price ≤ pBench ∧ 0 ≤ l.size) →
    0 ≤ q1 → q1 ≤ q2 →
    ExitWidth.walkSlippage pBench book q1 ≤ ExitWidth.walkSlippage pBench book q2

def depth_retention_proceeds_monotone_spec : Prop :=
  ∀ (book : List ExitWidth.BidLevel) (d1 d2 dScale q : Int),
    ExitWidth.SortedBids book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale → 0 ≤ d1 → d1 ≤ d2 → 0 ≤ q →
    ExitWidth.walkProceeds (ExitWidth.scaleBook d1 dScale book) q ≤
      ExitWidth.walkProceeds (ExitWidth.scaleBook d2 dScale book) q ∧
    ExitWidth.walkFilled (ExitWidth.scaleBook d1 dScale book) q ≤
      ExitWidth.walkFilled (ExitWidth.scaleBook d2 dScale book) q

def worst_depth_headroom_dominates_spec : Prop :=
  ∀ (book : List ExitWidth.BidLevel)
    (collateral markPrice entryPrice posSize qStar B dMin d dScale : Int),
    ExitWidth.SortedBids book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale → 0 ≤ dMin → dMin ≤ d → 0 ≤ qStar →
    ExitWidth.walkFilled (ExitWidth.scaleBook dMin dScale book) qStar = qStar →
    B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
          (ExitWidth.scaleBook dMin dScale book) →
    ExitWidth.walkFilled (ExitWidth.scaleBook d dScale book) qStar = qStar ∧
    B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
          (ExitWidth.scaleBook d dScale book)

def sorted_ask_walk_nondecreasing_slippage_spec : Prop :=
  ∀ (pBench : Int) (book : List ExitWidth.AskLevel) (q1 q2 : Int),
    (∀ l ∈ book, pBench ≤ l.price ∧ 0 ≤ l.size) →
    0 ≤ q1 → q1 ≤ q2 →
    ExitWidth.walkAskSlippage pBench book q1 ≤ ExitWidth.walkAskSlippage pBench book q2

def ask_depth_retention_cost_monotone_spec : Prop :=
  ∀ (book : List ExitWidth.AskLevel) (d1 d2 dScale q : Int),
    ExitWidth.SortedAsks book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale → 0 ≤ d1 → d1 ≤ d2 → 0 ≤ q →
    ExitWidth.walkAskFilled (ExitWidth.scaleAskBook d1 dScale book) q ≤
      ExitWidth.walkAskFilled (ExitWidth.scaleAskBook d2 dScale book) q ∧
    (ExitWidth.walkAskFilled (ExitWidth.scaleAskBook d1 dScale book) q = q →
      ExitWidth.walkAskCost (ExitWidth.scaleAskBook d2 dScale book) q ≤
        ExitWidth.walkAskCost (ExitWidth.scaleAskBook d1 dScale book) q)

def worst_ask_depth_headroom_dominates_spec : Prop :=
  ∀ (book : List ExitWidth.AskLevel)
    (collateral markPrice entryPrice posSize qStar B dMin d dScale : Int),
    ExitWidth.SortedAsks book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale → 0 ≤ dMin → dMin ≤ d → 0 ≤ qStar →
    ExitWidth.walkAskFilled (ExitWidth.scaleAskBook dMin dScale book) qStar = qStar →
    B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
          (ExitWidth.scaleAskBook dMin dScale book) →
    ExitWidth.walkAskFilled (ExitWidth.scaleAskBook d dScale book) qStar = qStar ∧
    B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
          (ExitWidth.scaleAskBook d dScale book)

-- =============================================================================
-- Module 6: GalahadCore.PmAmmKelly
-- =============================================================================

def kelly_jensen_discrete_concave_spec : Prop :=
  ∀ (u : Int → Int) (x1 xBar x2 w1 w2 : Int),
    PmAmmKelly.DiscreteConcave u →
    0 ≤ w2 → x1 ≤ xBar → xBar ≤ x2 →
    w1 * x1 + w2 * x2 = (w1 + w2) * xBar →
    w1 * u x1 + w2 * u x2 ≤ (w1 + w2) * u xBar

def meister_kl_growth_lower_bound_spec : Prop :=
  ∀ (u : Int → Int) (D scale q qHat : Int),
    PmAmmKelly.LogPinskerBound u D scale →
    0 < q → q < D → 0 < qHat → qHat < D →
    scale * D * (q - qHat) * (q - qHat) ≤
      2 * D * D * (PmAmmKelly.kellyUtility u D q q - PmAmmKelly.kellyUtility u D q qHat)

def pmamm_dao_fee_preserves_lp_reserve_spec : Prop :=
  ∀ (acc : PmAmmKelly.PmAmmAccounting) (grossIn daoFee creatorFee : Int),
    0 ≤ daoFee → 0 ≤ creatorFee → daoFee + creatorFee ≤ grossIn →
    let acc' := PmAmmKelly.applyTradeWithProtocolFee acc grossIn daoFee creatorFee
    PmAmmKelly.totalProtocolUsdc acc' = PmAmmKelly.totalProtocolUsdc acc + grossIn ∧
    acc'.lpUsdcPool - acc.lpUsdcPool = grossIn - daoFee - creatorFee ∧
    0 ≤ acc'.lpUsdcPool - acc.lpUsdcPool ∧
    acc.daoTreasury ≤ acc'.daoTreasury ∧
    acc.creatorTreasury ≤ acc'.creatorTreasury ∧
    (0 < daoFee + creatorFee → acc'.lpUsdcPool - acc.lpUsdcPool < grossIn)

def nezlobin_tassy_slot_scaling_monotone_spec : Prop :=
  ∀ (ell sigma cZeta gamma s1 s2 : Int),
    0 < ell → 0 < sigma → 0 < cZeta → 0 < gamma →
    0 < s1 → 0 < s2 → s1 * s1 < s2 * s2 →
    0 < PmAmmKelly.nezlobinLvrDen sigma cZeta gamma s1 ∧
    0 < PmAmmKelly.nezlobinLvrDen sigma cZeta gamma s2 ∧
    PmAmmKelly.nezlobinLvrNum ell sigma s1 *
      PmAmmKelly.nezlobinLvrDen sigma cZeta gamma s2 <
    PmAmmKelly.nezlobinLvrNum ell sigma s2 *
      PmAmmKelly.nezlobinLvrDen sigma cZeta gamma s1

def solana_400ms_lt_eth_12s_lvr_witness_spec : Prop :=
  PmAmmKelly.nezlobinLvrNum 1000 500 20 *
    PmAmmKelly.nezlobinLvrDen 500 17164 200 109 <
  PmAmmKelly.nezlobinLvrNum 1000 500 109 *
    PmAmmKelly.nezlobinLvrDen 500 17164 200 20

-- =============================================================================
-- Module 7: GalahadCore.EvoGuardrails
-- =============================================================================

def wash_sybil_ev_strictly_neg_spec : Prop :=
  ∀ (pol : EvoGuardrails.RebatePolicy) (usdcVol yesNoVol slipCost gasCost : Int),
    0 ≤ usdcVol → 0 ≤ yesNoVol → 0 ≤ slipCost → 0 ≤ gasCost →
    0 < usdcVol + yesNoVol →
    0 < pol.daoBurnBps →
    pol.totalUsdcRebateBps + pol.daoBurnBps ≤ pol.usdcFeeBps →
    pol.yesNoRebateBps ≤ 0 →
    (0 < yesNoVol → 0 < gasCost) →
    EvoGuardrails.sybilWashPnl pol usdcVol yesNoVol slipCost gasCost < 0

def jit_dwell_snapshot_zero_capture_spec : Prop :=
  ∀ {n : Nat} (minDwell : Nat) (budget : Int)
    (passive : Fin n → EvoGuardrails.LpEpochRecord)
    (jit : EvoGuardrails.LpEpochRecord),
    0 ≤ budget →
    (jit.dwellSlots < minDwell ∨ jit.minSnapshotStake ≤ 0) →
    EvoGuardrails.lpRebateShareNum minDwell budget jit = 0 ∧
    (∀ i, 0 ≤ EvoGuardrails.lpRebateShareNum minDwell budget (passive i)) ∧
    sumFin n (fun i => EvoGuardrails.eligibleStake minDwell (passive i)) +
      EvoGuardrails.eligibleStake minDwell jit =
      sumFin n (fun i => EvoGuardrails.eligibleStake minDwell (passive i))

def funding_adjusted_strike_eliminates_death_zone_spec : Prop :=
  ∀ (q S0 C0 m D F FMax SMark SIdx bAdv K1 : Int),
    0 < q → 0 < D → m < D →
    F ≤ FMax →
    SIdx - SMark ≤ bAdv →
    D * (C0 - F + q * (SMark - S0)) ≤ m * q * SMark →
    D * (q * S0 - C0 + FMax) + q * (D - m) * bAdv ≤ q * (D - m) * K1 →
    RangeWeld.noPayoff K1 SIdx = 1

def spoof_and_crowd_exit_width_dominance_spec : Prop :=
  ∀ (book : List ExitWidth.BidLevel) (dsMin dsTrue : List Int)
    (collateral markPrice entryPrice posSize qStar B aheadTrue aheadMax dScale : Int),
    ExitWidth.SortedBids book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale →
    EvoGuardrails.RetentionDominates dsMin dsTrue →
    0 ≤ aheadTrue → aheadTrue ≤ aheadMax → 0 ≤ qStar →
    let worstBook := EvoGuardrails.consumePrefix (EvoGuardrails.scaleBookVec dScale dsMin book) aheadMax
    let trueBook  := EvoGuardrails.consumePrefix (EvoGuardrails.scaleBookVec dScale dsTrue book) aheadTrue
    ExitWidth.walkFilled worstBook qStar = qStar →
    B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar worstBook →
    ExitWidth.walkFilled trueBook qStar = qStar ∧
    B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar trueBook

def usdc_sandwich_negative_ev_spec : Prop :=
  ∀ (qS pIn pOut feeBps sTolBps D : Int),
    0 < qS → 0 < pIn → 0 < D → feeBps < D →
    pOut * D ≤ pIn * (D + sTolBps) →
    sTolBps * (D - feeBps) < 2 * feeBps * D →
    EvoGuardrails.sandwichNetScaled qS pIn pOut feeBps D < 0

def trimmed_istl_byzantine_close_sound_spec : Prop :=
  ∀ (K : Int) (f : Nat) (xs ys : List ProofOfClose.OracleSample),
    2 * f < xs.length →
    ProofOfClose.SamplesWidened xs ys →
    (∀ s ∈ xs, 0 ≤ s.conf) →
    (xs.length - f ≤ EvoGuardrails.countCertYes K xs →
      EvoGuardrails.robustCloseVerdict K f xs = .yes ∧
      EvoGuardrails.robustCloseVerdict K f ys ≠ .no) ∧
    (EvoGuardrails.robustCloseVerdict K f xs = .no →
      EvoGuardrails.robustCloseVerdict K f ys ≠ .yes)

def impossibility_wick_rebound_static_european_double_loss_spec : Prop :=
  ∀ (q S0 C0 m D K1 N prem : Int),
    0 < S0 → 0 < prem →
    q * (D - m) ≤ D * (q * S0 - C0) →
    ∃ (sWick sTerm : Int),
      0 < sWick ∧ 0 < sTerm ∧
      D * (C0 + q * (sWick - S0)) ≤ m * q * sWick ∧
      RangeWeld.noPayoff K1 sTerm = 0 ∧
      C0 < C0 + prem - N * RangeWeld.noPayoff K1 sTerm

def impossibility_adl_solvency_fairness_wall_spec : Prop :=
  ∀ {n : Nat} (cap h : Fin n → Int) (deficit reserve : Int),
    (∀ i, h i ≤ cap i) →
    (sumFin n cap + reserve < deficit →
      0 < deficit - (sumFin n h + reserve)) ∧
    (0 < deficit → reserve ≤ 0 → deficit ≤ sumFin n h + reserve →
      ∃ i : Fin n, 0 < h i)

def spoof_and_crowd_short_exit_width_dominance_spec : Prop :=
  ∀ (book : List ExitWidth.AskLevel) (dsMin dsTrue : List Int)
    (collateral markPrice entryPrice posSize qStar B aheadTrue aheadMax dScale : Int),
    ExitWidth.SortedAsks book →
    (∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) →
    0 < dScale →
    EvoGuardrails.RetentionDominates dsMin dsTrue →
    0 ≤ aheadTrue → aheadTrue ≤ aheadMax → 0 ≤ qStar →
    let worstAskBook := EvoGuardrails.consumeAskPrefix (EvoGuardrails.scaleAskBookVec dScale dsMin book) aheadMax
    let trueAskBook  := EvoGuardrails.consumeAskPrefix (EvoGuardrails.scaleAskBookVec dScale dsTrue book) aheadTrue
    ExitWidth.walkAskFilled worstAskBook qStar = qStar →
    B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar worstAskBook →
    ExitWidth.walkAskFilled trueAskBook qStar = qStar ∧
    B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar trueAskBook

def short_funding_adjusted_ceiling_eliminates_death_zone_spec : Prop :=
  ∀ (q S0 C0 m D F FMax SMark SIdx bAdv K1 : Int),
    0 < q → 0 < D → 0 ≤ m →
    F ≤ FMax →
    SMark - SIdx ≤ bAdv →
    D * (C0 - F + q * (S0 - SMark)) ≤ m * q * SMark →
    q * (D + m) * K1 + q * (D + m) * bAdv < D * (q * S0 + C0 - FMax) →
    RangeWeld.yesPayoff K1 SIdx = 1

def impossibility_short_upside_wick_static_european_double_loss_spec : Prop :=
  ∀ (q S0 C0 m D K1 N prem : Int),
    0 < q → 0 < S0 → 0 < K1 → 0 < prem → 0 < D → 0 ≤ m →
    ∃ (sWick sTerm : Int),
      0 < sWick ∧ 0 < sTerm ∧
      D * (C0 + q * (S0 - sWick)) ≤ m * q * sWick ∧
      RangeWeld.yesPayoff K1 sTerm = 0 ∧
      C0 < C0 + prem - N * RangeWeld.yesPayoff K1 sTerm

end FrozenSpecs

end
