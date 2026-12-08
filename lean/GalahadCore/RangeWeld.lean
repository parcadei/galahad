module

public import GalahadSpec

/-!
# Range Weld Payoff Identity & Farkas Dual Infeasibility (`GalahadCore.RangeWeld`)

Proves:
1. Exact Range Weld identity: `yesPayoff K1 S + noPayoff K2 S = 1 + bandPayoff K1 K2 S`
   for ordered strikes `K1 < K2` across all underlying prices `S : Int`.
2. Bertsimas-Tsitsiklis §4.6 Farkas Dual Infeasibility Soundness over scaled integer
   portfolios `Fin m → Fin n → Int` via Fubini double-sum transposition.
3. Strict domination vs holding cash and vs buying separate band legs.
-/

namespace GalahadCore.RangeWeld

private theorem sumFin_le_sumFin {n : Nat} (f g : Fin n → Int)
    (h : ∀ i, f i ≤ g i) : sumFin n f ≤ sumFin n g := by
  induction n with
  | zero => exact Int.le_refl 0
  | succ k ih =>
    simp only [sumFin]
    have h1 := ih (fun i => f i.castSucc) (fun i => g i.castSucc) (fun i => h i.castSucc)
    have h2 := h (Fin.last k)
    omega

private theorem sumFin_add {n : Nat} (f g : Fin n → Int) :
    sumFin n (fun i => f i + g i) = sumFin n f + sumFin n g := by
  induction n with
  | zero => rfl
  | succ k ih =>
    simp only [sumFin]
    rw [ih (fun i => f i.castSucc) (fun i => g i.castSucc)]
    omega

private theorem sumFin_mul_left {n : Nat} (c : Int) (f : Fin n → Int) :
    sumFin n (fun i => c * f i) = c * sumFin n f := by
  induction n with
  | zero => simp [sumFin]
  | succ k ih =>
    simp only [sumFin]
    rw [ih (fun i => f i.castSucc), Int.mul_add]

private theorem sumFin_mul_right {n : Nat} (f : Fin n → Int) (c : Int) :
    sumFin n (fun i => f i * c) = sumFin n f * c := by
  induction n with
  | zero => simp [sumFin]
  | succ k ih =>
    simp only [sumFin]
    rw [ih (fun i => f i.castSucc), Int.add_mul]

private theorem sumFin_zero (n : Nat) : sumFin n (fun _ => 0) = 0 := by
  induction n with
  | zero => rfl
  | succ l ihl =>
    simp only [sumFin, ihl]
    omega

private theorem sumFin_swap {m n : Nat} (M : Fin m → Fin n → Int) :
    sumFin m (fun i => sumFin n (fun j => M i j)) =
      sumFin n (fun j => sumFin m (fun i => M i j)) := by
  induction m with
  | zero =>
    simp only [sumFin]
    exact (sumFin_zero n).symm
  | succ k ih =>
    simp only [sumFin]
    rw [ih (fun i j => M i.castSucc j)]
    rw [← sumFin_add]

private theorem mul_le_mul_of_nonneg_left_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    c * a ≤ c * b := by
  have hdiff : 0 ≤ b - a := by omega
  have hprod : 0 ≤ c * (b - a) := Int.mul_nonneg hc hdiff
  rw [Int.mul_sub] at hprod
  omega

private theorem mul_le_mul_of_nonneg_right_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    a * c ≤ b * c := by
  have h1 := mul_le_mul_of_nonneg_left_int h hc
  rw [Int.mul_comm c a, Int.mul_comm c b] at h1
  exact h1

private theorem mul_lt_mul_of_pos_left_int {a b c : Int} (h : a < b) (hc : 0 < c) :
    c * a < c * b := by
  have hdiff : 0 < b - a := by omega
  have hprod : 0 < c * (b - a) := Int.mul_pos hc hdiff
  rw [Int.mul_sub] at hprod
  omega

public section

theorem range_weld_payoff_identity (K1 K2 S : Int) (hK : K1 < K2) :
    yesPayoff K1 S + noPayoff K2 S = 1 + bandPayoff K1 K2 S := by
  simp only [yesPayoff, noPayoff, bandPayoff]
  split <;> split <;> split <;> omega

theorem farkas_dual_infeasibility_sound
    {m n : Nat} (A : Fin m → Fin n → Int) (c : Fin n → Int)
    (floor y : Fin m → Int) (budget : Int)
    (hy : ∀ i, 0 ≤ y i)
    (hdual : ∀ j, sumFin m (fun i => y i * A i j) ≤ c j)
    (hcert : budget < sumFin m (fun i => y i * floor i)) :
    ¬ ∃ x : Fin n → Int,
        (∀ j, 0 ≤ x j) ∧
        (∀ i, floor i ≤ sumFin n (fun j => A i j * x j)) ∧
        sumFin n (fun j => c j * x j) ≤ budget := by
  rintro ⟨x, hx, hfloor, hbud⟩
  have hstep1 :
      sumFin m (fun i => y i * floor i) ≤
        sumFin m (fun i => y i * sumFin n (fun j => A i j * x j)) :=
    sumFin_le_sumFin _ _ fun i => mul_le_mul_of_nonneg_left_int (hfloor i) (hy i)
  have hstep2 :
      sumFin m (fun i => y i * sumFin n (fun j => A i j * x j)) =
        sumFin n (fun j => sumFin m (fun i => y i * A i j) * x j) := by
    have hinner :
        (fun i => y i * sumFin n (fun j => A i j * x j)) =
          (fun i => sumFin n (fun j => (y i * A i j) * x j)) := by
      funext i
      rw [← sumFin_mul_left]
      congr 1
      funext j
      rw [Int.mul_assoc]
    rw [hinner, sumFin_swap]
    congr 1
    funext j
    exact sumFin_mul_right (fun i => y i * A i j) (x j)
  have hstep3 :
      sumFin n (fun j => sumFin m (fun i => y i * A i j) * x j) ≤
        sumFin n (fun j => c j * x j) :=
    sumFin_le_sumFin _ _ fun j => mul_le_mul_of_nonneg_right_int (hdual j) (hx j)
  omega

theorem range_weld_dominates_cash
    (K1 K2 S q scale costYes costNo : Int)
    (hK : K1 < K2) (hq : 0 < q) (hscale : 0 < scale)
    (hcost : costYes + costNo < scale) :
    q * (costYes + costNo) < q * scale ∧
    q * scale ≤ weldPortfolioPayoff K1 K2 S q scale ∧
    (K1 < S ∧ S ≤ K2 → weldPortfolioPayoff K1 K2 S q scale = 2 * q * scale) := by
  have hid := range_weld_payoff_identity K1 K2 S hK
  have hqs : 0 < q * scale := Int.mul_pos hq hscale
  refine ⟨mul_lt_mul_of_pos_left_int hcost hq, ?_, ?_⟩
  · simp only [weldPortfolioPayoff, hid]
    have hband : 0 ≤ bandPayoff K1 K2 S := by
      simp only [bandPayoff]; split <;> omega
    have hmul : q * scale * 1 ≤ q * scale * (1 + bandPayoff K1 K2 S) :=
      mul_le_mul_of_nonneg_left_int (by omega) (by omega)
    rw [Int.mul_one] at hmul
    exact hmul
  · intro hIn
    simp only [weldPortfolioPayoff, hid, bandPayoff, hIn, and_self, ↓reduceIte]
    have : q * scale * (1 + 1) = 2 * q * scale := by
      rw [Int.mul_add, Int.mul_one]
      have h2 : (2 : Int) * q * scale = q * scale + q * scale := by
        rw [show (2 : Int) = 1 + 1 from rfl, Int.add_mul, Int.one_mul, Int.add_mul]
      omega
    exact this

theorem range_weld_dominates_separate_legs
    (K1 K2 S q1 q2 scale costYes costNo bandCost : Int)
    (hK : K1 < K2) (hq : q1 ≤ q2) (hscale : 0 < scale)
    (hband : costYes + costNo - scale < bandCost) :
    weldPortfolioPayoff K1 K2 S q1 scale ≤
      weldPortfolioPayoff K1 K2 S q2 scale ∧
    (0 < q1 → q1 * (costYes + costNo - scale) < q1 * bandCost) := by
  have hid := range_weld_payoff_identity K1 K2 S hK
  refine ⟨?_, fun hq1 => mul_lt_mul_of_pos_left_int hband hq1⟩
  simp only [weldPortfolioPayoff, hid]
  have hpayPos : 0 ≤ scale * (1 + bandPayoff K1 K2 S) := by
    have hb : 0 ≤ bandPayoff K1 K2 S := by
      simp only [bandPayoff]; split <;> omega
    exact Int.mul_nonneg (by omega) (by omega)
  rw [Int.mul_assoc q1 scale _, Int.mul_assoc q2 scale _]
  exact mul_le_mul_of_nonneg_right_int hq hpayPos

end

end GalahadCore.RangeWeld
