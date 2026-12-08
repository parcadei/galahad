module

public import GalahadSpec

/-!
# pm-AMM Fee Separation, Nezlobin-Tassy Scaling & Kelly / Meister KL (`GalahadCore.PmAmmKelly`)

Proves:
1. `kelly_jensen_discrete_concave`: exact discrete Jensen inequality for any
   discrete-concave log-growth utility `u : Int → Int`.
2. `meister_kl_growth_lower_bound`: exact Pinsker / Meister quadratic KL
   growth-shortfall lower bound `scale * D * (q - qHat)^2 ≤ 2 D^2 (U(q,q) - U(q,qHat))`.
3. `pmamm_dao_fee_preserves_lp_reserve`: Predict `$PREDICT` DAO + creator 2%
   fee routing preserves total protocol USDC conservation and never inflates
   reported LP yield.
4. `nezlobin_tassy_slot_scaling_monotone` & `solana_400ms_lt_eth_12s_lvr_witness`:
   faster block times (`dt1 < dt2`) strictly reduce Nezlobin-Tassy LVR rate
   whenever `gamma > 0`, with kernel-verified Solana 400 ms vs Ethereum 12 s witness.
-/

namespace GalahadCore.PmAmmKelly

private theorem mul_le_mul_of_nonneg_left_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    c * a ≤ c * b := by
  have hdiff : 0 ≤ b - a := by omega
  have hprod : 0 ≤ c * (b - a) := Int.mul_nonneg hc hdiff
  rw [Int.mul_sub] at hprod
  omega

private theorem le_of_mul_le_mul_left_pos {a b c : Int} (hc : 0 < c) (h : c * a ≤ c * b) :
    a ≤ b := by
  by_cases hle : a ≤ b
  · exact hle
  · have hprod : 0 < c * (a - b) := Int.mul_pos hc (by omega)
    rw [Int.mul_sub] at hprod
    omega

private theorem lt_of_sq_lt_sq_pos {s1 s2 : Int} (hs1 : 0 < s1) (hs2 : 0 < s2)
    (hsq : s1 * s1 < s2 * s2) : s1 < s2 := by
  by_cases hlt : s1 < s2
  · exact hlt
  · have hge : s2 ≤ s1 := by omega
    have h1 : s2 * s2 ≤ s1 * s2 := by
      have hp := Int.mul_nonneg (by omega : 0 ≤ s1 - s2) (by omega : 0 ≤ s2)
      rw [Int.sub_mul] at hp; omega
    have h2 : s1 * s2 ≤ s1 * s1 := mul_le_mul_of_nonneg_left_int hge (by omega)
    omega

private theorem solana_witness_check :
    nezlobinLvrNum 1000 500 20 * nezlobinLvrDen 500 17164 200 109 <
      nezlobinLvrNum 1000 500 109 * nezlobinLvrDen 500 17164 200 20 := by
  decide +kernel

public section

theorem kelly_jensen_discrete_concave
    (u : Int → Int) (x1 xBar x2 w1 w2 : Int)
    (hconc : DiscreteConcave u)
    (hw2 : 0 ≤ w2) (hx1 : x1 ≤ xBar) (hx2 : xBar ≤ x2)
    (havg : w1 * x1 + w2 * x2 = (w1 + w2) * xBar) :
    w1 * u x1 + w2 * u x2 ≤ (w1 + w2) * u xBar := by
  have hbal : w1 * (xBar - x1) = w2 * (x2 - xBar) := by
    rw [Int.mul_sub, Int.mul_sub]
    rw [Int.add_mul] at havg
    omega
  by_cases hdx1 : x1 = xBar
  · subst hdx1
    have hzero : w2 * (x2 - x1) = 0 := by
      rw [Int.sub_self, Int.mul_zero] at hbal
      omega
    rcases Int.mul_eq_zero.mp hzero with hw2z | hx2z
    · rw [hw2z]; simp [Int.zero_mul, Int.add_zero]
    · have hx2eq : x2 = x1 := by omega
      rw [hx2eq, Int.add_mul]
      exact Int.le_refl _
  · have hposDx : 0 < xBar - x1 := by omega
    have hsec := hconc x1 xBar x2 hx1 hx2
    have hmul := mul_le_mul_of_nonneg_left_int hsec hw2
    have hlhs : w2 * ((xBar - x1) * (u x2 - u xBar)) =
        (xBar - x1) * (w2 * (u x2 - u xBar)) := by
      rw [← Int.mul_assoc, Int.mul_comm w2 (xBar - x1), Int.mul_assoc]
    have hrhs : w2 * ((x2 - xBar) * (u xBar - u x1)) =
        (xBar - x1) * (w1 * (u xBar - u x1)) := by
      rw [← Int.mul_assoc, ← hbal, Int.mul_comm w1 (xBar - x1), Int.mul_assoc]
    rw [hlhs, hrhs] at hmul
    have hcancel := le_of_mul_le_mul_left_pos hposDx hmul
    rw [Int.mul_sub, Int.mul_sub] at hcancel
    rw [Int.add_mul]
    omega

theorem meister_kl_growth_lower_bound
    (u : Int → Int) (D scale q qHat : Int)
    (hlog : LogPinskerBound u D scale)
    (hq0 : 0 < q) (hqD : q < D) (hhat0 : 0 < qHat) (hhatD : qHat < D) :
    scale * D * (q - qHat) * (q - qHat) ≤
      2 * D * D * (kellyUtility u D q q - kellyUtility u D q qHat) := by
  have hwin := hlog qHat q hhat0 (by omega) hq0 (by omega)
  have hlose := hlog (D - qHat) (D - q) (by omega) (by omega) (by omega) (by omega)
  have hdiffLose : (D - qHat) - (D - q) = q - qHat := by omega
  have hdiffWin : qHat - q = -(q - qHat) := by omega
  rw [hdiffLose] at hlose
  have hsqEq : (qHat - q) * (qHat - q) = (q - qHat) * (q - qHat) := by
    rw [hdiffWin, Int.neg_mul, Int.mul_neg, Int.neg_neg]
  rw [Int.mul_assoc q (qHat - q) (qHat - q), hsqEq, ← Int.mul_assoc] at hwin
  have hsum :
      2 * D * D * q * (u qHat - u q) + 2 * D * D * (D - q) * (u (D - qHat) - u (D - q)) ≤
        scale * (2 * D * D * (qHat - q) - q * (q - qHat) * (q - qHat)) +
        scale * (2 * D * D * (q - qHat) - (D - q) * (q - qHat) * (q - qHat)) := by
    omega
  have hlhsEq :
      2 * D * D * q * (u qHat - u q) + 2 * D * D * (D - q) * (u (D - qHat) - u (D - q)) =
        -(2 * D * D * (kellyUtility u D q q - kellyUtility u D q qHat)) := by
    simp only [kellyUtility]
    rw [Int.mul_assoc (2 * D * D) q _, Int.mul_assoc (2 * D * D) (D - q) _]
    rw [← Int.mul_add, ← Int.mul_neg]
    congr 1
    rw [Int.mul_sub, Int.mul_sub]
    omega
  have hrhsEq :
      scale * (2 * D * D * (qHat - q) - q * (q - qHat) * (q - qHat)) +
        scale * (2 * D * D * (q - qHat) - (D - q) * (q - qHat) * (q - qHat)) =
        -(scale * D * (q - qHat) * (q - qHat)) := by
    rw [← Int.mul_add]
    have hlinCancel :
        2 * D * D * (qHat - q) + 2 * D * D * (q - qHat) = 0 := by
      rw [← Int.mul_add]
      have hz : (qHat - q) + (q - qHat) = 0 := by omega
      rw [hz, Int.mul_zero]
    have hquadSum :
        q * (q - qHat) * (q - qHat) + (D - q) * (q - qHat) * (q - qHat) =
          D * (q - qHat) * (q - qHat) := by
      rw [← Int.add_mul, ← Int.add_mul]
      congr 2
      omega
    have hinner :
        2 * D * D * (qHat - q) - q * (q - qHat) * (q - qHat) +
          (2 * D * D * (q - qHat) - (D - q) * (q - qHat) * (q - qHat)) =
          -(D * (q - qHat) * (q - qHat)) := by
      omega
    rw [hinner, Int.mul_neg, ← Int.mul_assoc scale (D * (q - qHat)) _, ← Int.mul_assoc scale D _]
  rw [hlhsEq, hrhsEq] at hsum
  omega

theorem pmamm_dao_fee_preserves_lp_reserve
    (acc : PmAmmAccounting) (grossIn daoFee creatorFee : Int)
    (hdao : 0 ≤ daoFee) (hcr : 0 ≤ creatorFee) (hsum : daoFee + creatorFee ≤ grossIn) :
    let acc' := applyTradeWithProtocolFee acc grossIn daoFee creatorFee
    totalProtocolUsdc acc' = totalProtocolUsdc acc + grossIn ∧
    acc'.lpUsdcPool - acc.lpUsdcPool = grossIn - daoFee - creatorFee ∧
    0 ≤ acc'.lpUsdcPool - acc.lpUsdcPool ∧
    acc.daoTreasury ≤ acc'.daoTreasury ∧
    acc.creatorTreasury ≤ acc'.creatorTreasury ∧
    (0 < daoFee + creatorFee → acc'.lpUsdcPool - acc.lpUsdcPool < grossIn) := by
  dsimp only [applyTradeWithProtocolFee, totalProtocolUsdc]
  refine ⟨by omega, by omega, by omega, by omega, by omega, fun hpos => by omega⟩

theorem nezlobin_tassy_slot_scaling_monotone
    (ell sigma cZeta gamma s1 s2 : Int)
    (hell : 0 < ell) (hsigma : 0 < sigma) (hc : 0 < cZeta) (hgam : 0 < gamma)
    (hs1 : 0 < s1) (hs2 : 0 < s2) (hsq : s1 * s1 < s2 * s2) :
    0 < nezlobinLvrDen sigma cZeta gamma s1 ∧
    0 < nezlobinLvrDen sigma cZeta gamma s2 ∧
    nezlobinLvrNum ell sigma s1 * nezlobinLvrDen sigma cZeta gamma s2 <
      nezlobinLvrNum ell sigma s2 * nezlobinLvrDen sigma cZeta gamma s1 := by
  have hsLt : s1 < s2 := lt_of_sq_lt_sq_pos hs1 hs2 hsq
  have hcg : 0 < cZeta * gamma := Int.mul_pos hc hgam
  have hden1 : 0 < nezlobinLvrDen sigma cZeta gamma s1 := by
    simp only [nezlobinLvrDen]
    have hp : 0 < 2 * sigma * s1 := Int.mul_pos (Int.mul_pos (by omega) hsigma) hs1
    omega
  have hden2 : 0 < nezlobinLvrDen sigma cZeta gamma s2 := by
    simp only [nezlobinLvrDen]
    have hp : 0 < 2 * sigma * s2 := Int.mul_pos (Int.mul_pos (by omega) hsigma) hs2
    omega
  refine ⟨hden1, hden2, ?_⟩
  simp only [nezlobinLvrNum, nezlobinLvrDen]
  have hcoeff : 0 < ell * sigma * sigma * (cZeta * gamma) :=
    Int.mul_pos (Int.mul_pos (Int.mul_pos hell hsigma) hsigma) hcg
  have hdiffPos : 0 < ell * sigma * sigma * (cZeta * gamma) * (s2 - s1) :=
    Int.mul_pos hcoeff (by omega)
  have hexpand :
      ell * sigma * sigma * s2 * (2 * sigma * s1 + cZeta * gamma) -
        ell * sigma * sigma * s1 * (2 * sigma * s2 + cZeta * gamma) =
        ell * sigma * sigma * (cZeta * gamma) * (s2 - s1) := by
    rw [Int.mul_add, Int.mul_add]
    have hcomm :
        ell * sigma * sigma * s2 * (2 * sigma * s1) =
          ell * sigma * sigma * s1 * (2 * sigma * s2) := by
      have h1 : s2 * (2 * sigma * s1) = s1 * (2 * sigma * s2) := by
        rw [Int.mul_comm s2 _, Int.mul_assoc, Int.mul_comm s1 s2, ← Int.mul_assoc, Int.mul_comm _ s1]
      rw [Int.mul_assoc (ell * sigma * sigma) s2 _, Int.mul_assoc (ell * sigma * sigma) s1 _, h1]
    have h2 :
        ell * sigma * sigma * s2 * (cZeta * gamma) -
          ell * sigma * sigma * s1 * (cZeta * gamma) =
          ell * sigma * sigma * (cZeta * gamma) * (s2 - s1) := by
      rw [Int.mul_right_comm (ell * sigma * sigma) s2 (cZeta * gamma),
          Int.mul_right_comm (ell * sigma * sigma) s1 (cZeta * gamma),
          ← Int.mul_sub]
    omega
  omega

theorem solana_400ms_lt_eth_12s_lvr_witness :
    nezlobinLvrNum 1000 500 20 * nezlobinLvrDen 500 17164 200 109 <
      nezlobinLvrNum 1000 500 109 * nezlobinLvrDen 500 17164 200 20 :=
  solana_witness_check

end

end GalahadCore.PmAmmKelly
