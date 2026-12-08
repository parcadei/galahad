module

public import GalahadSpec

/-!
# HOLONOMY Coboundary Exactness & Borromean 3-Way Obstruction (`GalahadCore.Holonomy`)

Proves:
1. Coherent probability distributions over world states `Fin k` induce identically
   zero coboundary residual energy `E_{H^1} = 0` on threshold ladders, mutual
   exclusions, and partitions.
2. Existence of a strict Dutch-book trade certifies non-membership in the coherent
   marginal polytope.
3. Kernel-checked (`decide +kernel`, zero `native_decide`) Borromean 3-way
   obstruction witness where every pairwise exclusion residual is `0` yet the
   3-way joint admits a guaranteed `+20` Dutch-book across all 4 admissible worlds.
-/

namespace GalahadCore.Holonomy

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

private theorem sumFin_weighted_strict_lt {k : Nat} (w : Fin k → Int) (c : Int) (g : Fin k → Int)
    (hw : ∀ s, 0 ≤ w s) (hsum : 0 < sumFin k w) (hlt : ∀ s, c < g s) :
    sumFin k w * c < sumFin k (fun s => w s * g s) := by
  induction k with
  | zero =>
    simp only [sumFin] at hsum
    omega
  | succ n ih =>
    simp only [sumFin] at hsum ⊢
    have htailNonneg : 0 ≤ sumFin n (fun s => w s.castSucc) := by
      have hz : sumFin n (fun _ : Fin n => (0 : Int)) = 0 := by
        clear ih hsum hw hlt w g c
        induction n with
        | zero => rfl
        | succ l ihl => simp only [sumFin, ihl]; omega
      rw [← hz]
      exact sumFin_le_sumFin _ _ (fun s => hw s.castSucc)
    have hlastNonneg : 0 ≤ w (Fin.last n) := hw (Fin.last n)
    have hlastLe : w (Fin.last n) * c ≤ w (Fin.last n) * g (Fin.last n) := by
      have hd : 0 ≤ g (Fin.last n) - c := by have := hlt (Fin.last n); omega
      have hp := Int.mul_nonneg hlastNonneg hd
      rw [Int.mul_sub] at hp
      omega
    rw [Int.add_mul]
    by_cases htailPos : 0 < sumFin n (fun s => w s.castSucc)
    · have hih := ih (fun s => w s.castSucc) (fun s => g s.castSucc)
        (fun s => hw s.castSucc) htailPos (fun s => hlt s.castSucc)
      omega
    · have hlastPos : 0 < w (Fin.last n) := by omega
      have hlastLt : w (Fin.last n) * c < w (Fin.last n) * g (Fin.last n) := by
        have hd : 0 < g (Fin.last n) - c := by have := hlt (Fin.last n); omega
        have hp := Int.mul_pos hlastPos hd
        rw [Int.mul_sub] at hp
        omega
      have htailLe :
          sumFin n (fun s => w s.castSucc) * c ≤
            sumFin n (fun s => w s.castSucc * g s.castSucc) := by
        rw [← sumFin_mul_right]
        exact sumFin_le_sumFin _ _ fun s => by
          have hd : 0 ≤ g s.castSucc - c := by have := hlt s.castSucc; omega
          have hp := Int.mul_nonneg (hw s.castSucc) hd
          rw [Int.mul_sub] at hp
          omega
      omega

private theorem borromean_pairs_ok :
    ∀ (i j : Fin 3), i ≠ j →
      exclusionResidual 100 (borromeanQuote i) (borromeanQuote j) = 0 := by
  decide +kernel

private theorem borromean_dutch_book_margin :
    ∀ (s : Fin 4),
      sumFin 3 (fun i => borromeanTrade i * borromeanQuote i) + 20 ≤
        100 * sumFin 3 (fun i => borromeanTrade i * indicatorInt (borromeanEvent i s)) := by
  decide +kernel

public section

theorem coherent_ladder_coboundary_zero
    {k : Nat} (w : Fin k → Int) (E1 E2 : Fin k → Bool)
    (hw : ∀ s, 0 ≤ w s)
    (himp : ∀ s, E2 s = true → E1 s = true) :
    coboundaryEnergy (ladderResidual (coherentProb w E1) (coherentProb w E2)) = 0 := by
  have hle : coherentProb w E2 ≤ coherentProb w E1 := by
    apply sumFin_le_sumFin
    intro s
    cases h2 : E2 s
    · simp only [indicatorInt]
      cases E1 s <;> simp [Int.mul_zero, Int.mul_one, hw s]
    · have h1 := himp s h2
      simp [h1, indicatorInt]
  have hres : ladderResidual (coherentProb w E1) (coherentProb w E2) = 0 := by
    simp only [ladderResidual, posPart]
    split <;> omega
  simp [coboundaryEnergy, hres]

theorem coherent_exclusion_coboundary_zero
    {k : Nat} (w : Fin k → Int) (E1 E2 : Fin k → Bool) (D : Int)
    (hw : ∀ s, 0 ≤ w s) (hsum : sumFin k w = D)
    (hexcl : ∀ s, ¬(E1 s = true ∧ E2 s = true)) :
    coboundaryEnergy (exclusionResidual D (coherentProb w E1) (coherentProb w E2)) = 0 := by
  have hle : coherentProb w E1 + coherentProb w E2 ≤ D := by
    rw [← hsum]
    simp only [coherentProb]
    rw [← sumFin_add]
    apply sumFin_le_sumFin
    intro s
    cases h1 : E1 s <;> cases h2 : E2 s
    · simp [indicatorInt, hw s]
    · simp [indicatorInt]
    · simp [indicatorInt]
    · exact absurd ⟨h1, h2⟩ (hexcl s)
  have hres : exclusionResidual D (coherentProb w E1) (coherentProb w E2) = 0 := by
    simp only [exclusionResidual, posPart]
    split <;> omega
  simp [coboundaryEnergy, hres]

theorem coherent_partition_coboundary_zero
    {k m : Nat} (w : Fin k → Int) (P : Fin m → Fin k → Bool) (D : Int)
    (hsum : sumFin k w = D)
    (hpart : ∀ s, sumFin m (fun i => indicatorInt (P i s)) = 1) :
    partitionResidual D (fun i => coherentProb w (P i)) = 0 := by
  have htot : sumFin m (fun i => coherentProb w (P i)) = D := by
    simp only [coherentProb]
    rw [sumFin_swap]
    have hinner :
        (fun s => sumFin m (fun i => w s * indicatorInt (P i s))) = w := by
      funext s
      rw [sumFin_mul_left, hpart s, Int.mul_one]
    rw [hinner, hsum]
  simp [partitionResidual, htot]

theorem dutch_book_certifies_incoherence
    {k m : Nat} (E : Fin m → Fin k → Bool) (q t : Fin m → Int) (D : Int)
    (hD : 0 < D)
    (hdutch : ∀ s : Fin k,
      sumFin m (fun i => t i * q i) <
        D * sumFin m (fun i => t i * indicatorInt (E i s))) :
    ¬ ∃ w : Fin k → Int,
        (∀ s, 0 ≤ w s) ∧ sumFin k w = D ∧ ∀ i, q i = coherentProb w (E i) := by
  rintro ⟨w, hw, hsum, hq⟩
  have hstrict :
      sumFin k w * sumFin m (fun i => t i * q i) <
        sumFin k (fun s => w s * (D * sumFin m (fun i => t i * indicatorInt (E i s)))) :=
    sumFin_weighted_strict_lt w _ _ hw (by omega) hdutch
  have hrhs :
      sumFin k (fun s => w s * (D * sumFin m (fun i => t i * indicatorInt (E i s)))) =
        D * sumFin m (fun i => t i * q i) := by
    have hpull :
        (fun s => w s * (D * sumFin m (fun i => t i * indicatorInt (E i s)))) =
          (fun s => D * sumFin m (fun i => t i * (w s * indicatorInt (E i s)))) := by
      funext s
      rw [← sumFin_mul_left D, ← sumFin_mul_left (w s), ← sumFin_mul_left D]
      congr 1
      funext i
      rw [Int.mul_left_comm (w s) D _, Int.mul_left_comm (w s) (t i) _]
    rw [hpull, sumFin_mul_left, sumFin_swap]
    congr 1
    congr 1
    funext i
    rw [sumFin_mul_left]
    change t i * coherentProb w (E i) = t i * q i
    rw [← hq i]
  rw [hsum, hrhs] at hstrict
  omega

theorem borromean_three_way_obstruction :
    (∀ (i j : Fin 3), i ≠ j →
      exclusionResidual 100 (borromeanQuote i) (borromeanQuote j) = 0) ∧
    (∀ (s : Fin 4),
      sumFin 3 (fun i => borromeanTrade i * borromeanQuote i) + 20 ≤
        100 * sumFin 3 (fun i =>
          borromeanTrade i * indicatorInt (borromeanEvent i s))) ∧
    ¬ ∃ w : Fin 4 → Int,
        (∀ s, 0 ≤ w s) ∧ sumFin 4 w = 100 ∧
        ∀ i, borromeanQuote i = coherentProb w (borromeanEvent i) := by
  refine ⟨borromean_pairs_ok, borromean_dutch_book_margin, ?_⟩
  exact dutch_book_certifies_incoherence borromeanEvent borromeanQuote borromeanTrade 100
    (by omega) fun s => by
      have hm := borromean_dutch_book_margin s
      omega

end

end GalahadCore.Holonomy
