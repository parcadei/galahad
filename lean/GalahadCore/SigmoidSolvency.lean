module

public import GalahadSpec

/-!
# SIGMOID Binary-Perp Solvency & Bregman Reserve Invariant (`GalahadCore.SigmoidSolvency`)

Formalizes Nechepurenko (arXiv:2605.10400) Proposition 1 & Corollary 2 together
with Galahad's resolution-aware leverage glidepath (`L_max = 1` before expiry)
and inductive Bregman self-financing reserve conservation.
-/

namespace GalahadCore.SigmoidSolvency

private theorem badDebt_eq_zero_of_nonneg {e : Int} (h : 0 ≤ e) : badDebt e = 0 := by
  simp only [badDebt, posPart]
  split <;> omega

private theorem badDebt_pos_of_neg {e : Int} (h : e < 0) : 0 < badDebt e := by
  simp only [badDebt, posPart]
  split <;> omega

private theorem lt_of_mul_eq_of_gt_one {c n L : Int} (hn : 0 < n) (hL : 1 < L)
    (heq : c * L = n) : c < n := by
  have hcPos : 0 < c := by
    by_cases hp : 0 < c
    · exact hp
    · have hneg : 0 ≤ -c := by omega
      have hprod : 0 ≤ (-c) * L := Int.mul_nonneg hneg (by omega)
      rw [Int.neg_mul] at hprod
      omega
  have hdiff : 0 < c * (L - 1) := Int.mul_pos hcPos (by omega)
  rw [Int.mul_sub, Int.mul_one] at hdiff
  omega

private theorem reserveStep_nonneg {r : Int} {ev : SettlementEvent}
    (hr : 0 ≤ r) (hfee : 0 ≤ ev.fee) (hgate : ev.payout ≤ r + ev.collateral) :
    0 ≤ reserveStep r ev := by
  simp only [reserveStep, posPart]
  split <;> omega

public section

theorem long_mtm_telescopes (C0 x p0 qMark outcome : Int) :
    longTelescopedEquity C0 x p0 qMark outcome =
      longTerminalEquity C0 x p0 outcome := by
  simp only [longTelescopedEquity, longTerminalEquity]
  rw [Int.add_assoc, ← Int.mul_add]
  have htel : qMark - p0 + (outcome - qMark) = outcome - p0 := by omega
  rw [htel]

theorem naive_binary_perp_long_shortfall (C0 x p0 L : Int)
    (hx : 0 < x) (hp0 : 0 < p0) (hL : 1 < L) (hlev : C0 * L = x * p0) :
    0 < badDebt (longTerminalEquity C0 x p0 0) := by
  have hnotional : 0 < x * p0 := Int.mul_pos hx hp0
  have hshort : C0 < x * p0 := lt_of_mul_eq_of_gt_one hnotional hL hlev
  apply badDebt_pos_of_neg
  simp only [longTerminalEquity]
  rw [Int.zero_sub, Int.mul_neg]
  omega

theorem naive_binary_perp_short_shortfall (C0 x p0 scale L : Int)
    (hx : 0 < x) (hp0 : p0 < scale) (hL : 1 < L) (hlev : C0 * L = x * (scale - p0)) :
    0 < badDebt (shortTerminalEquity C0 x p0 scale) := by
  have hnotional : 0 < x * (scale - p0) := Int.mul_pos hx (by omega)
  have hshort : C0 < x * (scale - p0) := lt_of_mul_eq_of_gt_one hnotional hL hlev
  apply badDebt_pos_of_neg
  simp only [shortTerminalEquity]
  have hneg : p0 - scale = -(scale - p0) := by omega
  rw [hneg, Int.mul_neg]
  omega

theorem galahad_leverage_glidepath_hits_one (maxLev s1 s2 : Nat) (h : s1 ≤ s2) :
    leverageCap 0 maxLev = 1 ∧ leverageCap s1 maxLev ≤ leverageCap s2 maxLev := by
  refine ⟨rfl, ?_⟩
  simp only [leverageCap]
  split
  · split <;> omega
  · split <;> omega

theorem galahad_terminal_bad_debt_zero
    (C0Long C0Short x p0 scale outcome : Int)
    (hx : 0 ≤ x) (hp0 : 0 ≤ p0) (hpScale : p0 ≤ scale)
    (hLong : x * p0 ≤ C0Long) (hShort : x * (scale - p0) ≤ C0Short)
    (hout : outcome = 0 ∨ outcome = scale) :
    badDebt (longTerminalEquity C0Long x p0 outcome) = 0 ∧
    badDebt (shortTerminalEquity C0Short x p0 outcome) = 0 := by
  have hxp0 : 0 ≤ x * p0 := Int.mul_nonneg hx hp0
  have hxsp : 0 ≤ x * (scale - p0) := Int.mul_nonneg hx (by omega)
  rcases hout with h0 | h1
  · rw [h0]
    refine ⟨badDebt_eq_zero_of_nonneg ?_, badDebt_eq_zero_of_nonneg ?_⟩
    · simp only [longTerminalEquity]
      rw [Int.zero_sub, Int.mul_neg]
      omega
    · simp only [shortTerminalEquity, Int.sub_zero]
      omega
  · rw [h1]
    refine ⟨badDebt_eq_zero_of_nonneg ?_, badDebt_eq_zero_of_nonneg ?_⟩
    · simp only [longTerminalEquity]
      omega
    · simp only [shortTerminalEquity]
      have hneg : p0 - scale = -(scale - p0) := by omega
      rw [hneg, Int.mul_neg]
      omega

theorem bregman_reserve_inductive_nonneg
    (events : List SettlementEvent) (r0 : Int)
    (hr0 : 0 ≤ r0) (hgated : eventsGated r0 events) :
    0 ≤ runReserve r0 events := by
  induction events generalizing r0 with
  | nil => exact hr0
  | cons ev rest ih =>
    rcases hgated with ⟨hfee, hgate, hrest⟩
    exact ih (reserveStep r0 ev) (reserveStep_nonneg hr0 hfee hgate) hrest

end

end GalahadCore.SigmoidSolvency
