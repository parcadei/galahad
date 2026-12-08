module

public import GalahadSpec

/-!
# Evo-CEGIS Adversarial Guardrails & Physical Impossibility Walls (`GalahadCore.EvoGuardrails`)

Proves 8 admissible guardrail safety theorems and 3 physical impossibility walls:
1. `wash_sybil_ev_strictly_neg`: permanent DAO burn + `totalUsdcRebateBps + daoBurnBps ≤ usdcFeeBps`
   + non-positive `YES ↔ NO` rebate + positive gas on `YES ↔ NO` volume forces strictly negative
   wash-trading PnL.
2. `jit_dwell_snapshot_zero_capture`: minimum dwell + minimum-balance epoch snapshot gives
   1-slot JIT liquidity `0` share and `0` dilution of passive LPs' eligible-stake denominator.
3. `funding_adjusted_strike_eliminates_death_zone`: forward funding + adverse mark-index basis
   strike cushion guarantees `noPayoff K1 SIdx = 1` upon liquidation.
4. `spoof_and_crowd_exit_width_dominance`: non-uniform per-level retention `RetentionDominates`
   and ahead-of-queue crowd/Jito sweep `consumePrefix` preserve full fill and equity headroom
   dominance on `SortedBids`.
5. `usdc_sandwich_negative_ev`: exact algebraic barrier `sTolBps * (D - feeBps) < 2 * feeBps * D`
   forces strictly negative 2-leg sandwich PnL.
6. `trimmed_istl_byzantine_close_sound`: trimmed Interval-STL quorum (`2 * f < n`) tolerates up to
   `f` missing or wide-band uncertain slots on a certifying window and preserves `SamplesWidened`
   non-flip soundness (full arbitrary Byzantine value corruption requires `n ≥ 3 * f + 1`).
7. `impossibility_wick_rebound_static_european_double_loss`: constructive positive witness proving
   any levered continuously monitored perp hedged only by a static European binary shield suffers
   strict double-loss on a wick-below-liquidation + rebound-above-strike path.
8. `impossibility_adl_solvency_fairness_wall`: systemic deficit exceeding collectible capacity plus
   reserve forces strictly positive uncollectible debt, and solvency under `deficit > 0`, `reserve ≤ 0`
   forces at least one winner haircut `h i > 0`.
9. `spoof_and_crowd_short_exit_width_dominance`: non-uniform per-level ask retention
   `RetentionDominates` and ahead-of-queue crowd sweep `consumeAskPrefix` preserve full buyback fill
   and short equity headroom dominance on `SortedAsks`.
10. `short_funding_adjusted_ceiling_eliminates_death_zone`: short negative-funding + adverse
    mark-index basis ceiling cushion guarantees `yesPayoff K1 SIdx = 1` upon short liquidation.
11. `impossibility_short_upside_wick_static_european_double_loss`: constructive positive witness
    proving any levered continuously monitored short hedged only by a static European `YES` shield
    suffers strict double-loss on an upside-wick liquidation + drop-below-ceiling path.
-/

namespace GalahadCore.EvoGuardrails

-- =============================================================================
-- Private Arithmetic & Finite-Sum Helpers
-- =============================================================================

private theorem mul_le_mul_of_nonneg_left_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    c * a ≤ c * b := by
  have hprod : 0 ≤ c * (b - a) := Int.mul_nonneg hc (by omega)
  rw [Int.mul_sub] at hprod
  omega

private theorem mul_le_mul_of_nonneg_right_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    a * c ≤ b * c := by
  have hprod : 0 ≤ (b - a) * c := Int.mul_nonneg (by omega) hc
  rw [Int.sub_mul] at hprod
  omega

private theorem le_of_mul_le_mul_left_pos {a b c : Int} (hc : 0 < c) (h : c * a ≤ c * b) :
    a ≤ b := by
  by_cases hle : a ≤ b
  · exact hle
  · have hprod : 0 < c * (a - b) := Int.mul_pos hc (by omega)
    rw [Int.mul_sub] at hprod
    omega

private theorem lt_of_mul_lt_mul_left_pos {a b c : Int} (hc : 0 < c) (h : c * a < c * b) :
    a < b := by
  by_cases hlt : a < b
  · exact hlt
  · have hprod : 0 ≤ c * (a - b) := Int.mul_nonneg (by omega) (by omega)
    rw [Int.mul_sub] at hprod
    omega

private theorem sumFin_le_sumFin {n : Nat} (f g : Fin n → Int)
    (h : ∀ i, f i ≤ g i) : sumFin n f ≤ sumFin n g := by
  induction n with
  | zero => exact Int.le_refl 0
  | succ k ih =>
    simp only [sumFin]
    have h1 := ih (fun i => f i.castSucc) (fun i => g i.castSucc) (fun i => h i.castSucc)
    have h2 := h (Fin.last k)
    omega

private theorem exists_pos_of_sumFin_pos {n : Nat} (h : Fin n → Int)
    (hpos : 0 < sumFin n h) : ∃ i : Fin n, 0 < h i := by
  induction n with
  | zero =>
    simp only [sumFin] at hpos
    omega
  | succ k ih =>
    simp only [sumFin] at hpos
    by_cases hlast : 0 < h (Fin.last k)
    · exact ⟨Fin.last k, hlast⟩
    · rcases ih (fun i => h i.castSucc) (by omega) with ⟨i, hi⟩
      exact ⟨i.castSucc, hi⟩

-- =============================================================================
-- Private Orderbook Dominance Helpers (Theorem 4)
-- =============================================================================

private inductive BookThinner : List ExitWidth.BidLevel → List ExitWidth.BidLevel → Prop
  | nil : BookThinner [] []
  | cons {l1 l2 : ExitWidth.BidLevel} {r1 r2 : List ExitWidth.BidLevel} :
      l1.price = l2.price → l1.size ≤ l2.size →
      BookThinner r1 r2 → BookThinner (l1 :: r1) (l2 :: r2)

private theorem bookThinner_refl (book : List ExitWidth.BidLevel) : BookThinner book book := by
  induction book with
  | nil => exact BookThinner.nil
  | cons l rest ih => exact BookThinner.cons rfl (Int.le_refl l.size) ih

private theorem sortedBids_head_ge_all {l : ExitWidth.BidLevel} {rest : List ExitWidth.BidLevel}
    (hs : ExitWidth.SortedBids (l :: rest)) : ∀ x ∈ rest, x.price ≤ l.price := by
  induction rest generalizing l with
  | nil => intro x hx; cases hx
  | cons l2 tl ih =>
    cases hs with
    | cons hle hrest =>
      intro x hx
      cases hx with
      | head => exact hle
      | tail _ hmem => exact Int.le_trans (ih hrest x hmem) hle

private theorem sortedBids_tail {l : ExitWidth.BidLevel} {rest : List ExitWidth.BidLevel}
    (hs : ExitWidth.SortedBids (l :: rest)) : ExitWidth.SortedBids rest := by
  cases hs with
  | single => exact ExitWidth.SortedBids.nil
  | cons _ hrest => exact hrest

private theorem sortedBids_with_head_size {l : ExitWidth.BidLevel}
    {rest : List ExitWidth.BidLevel} {s : Int} (hs : ExitWidth.SortedBids (l :: rest)) :
    ExitWidth.SortedBids ({ price := l.price, size := s } :: rest) := by
  cases hs with
  | single => exact ExitWidth.SortedBids.single _
  | cons hle hrest => exact ExitWidth.SortedBids.cons hle hrest

private theorem bookThinner_sorted {b1 b2 : List ExitWidth.BidLevel}
    (ht : BookThinner b1 b2) (hs : ExitWidth.SortedBids b1) : ExitWidth.SortedBids b2 := by
  induction ht with
  | nil => exact ExitWidth.SortedBids.nil
  | @cons l1 l2 r1 r2 hprice _ hrest ih =>
    cases hrest with
    | nil => exact ExitWidth.SortedBids.single l2
    | @cons l1' l2' r1' r2' hprice' hsz' hrest' =>
      cases hs with
      | cons hle hs' =>
        have hle2 : l2'.price ≤ l2.price := by omega
        exact ExitWidth.SortedBids.cons hle2 (ih hs')

private theorem walkProceeds_zero (book : List ExitWidth.BidLevel) :
    ExitWidth.walkProceeds book 0 = 0 := by
  cases book <;> simp [ExitWidth.walkProceeds]

private theorem consumePrefix_zero (book : List ExitWidth.BidLevel) :
    consumePrefix book 0 = book := by
  cases book <;> simp [consumePrefix]

private theorem walkProceeds_marginal_cap (book : List ExitWidth.BidLevel) (pCap a d : Int)
    (hpCap : 0 ≤ pCap)
    (hp : ∀ l ∈ book, l.price ≤ pCap) (hsizes : ∀ l ∈ book, 0 ≤ l.size)
    (ha : 0 ≤ a) (hd : 0 ≤ d) :
    ExitWidth.walkProceeds book (a + d) ≤ ExitWidth.walkProceeds book a + d * pCap := by
  induction book generalizing a d with
  | nil =>
    simp only [ExitWidth.walkProceeds]
    have hmul : 0 ≤ d * pCap := Int.mul_nonneg hd hpCap
    omega
  | cons lvl rest ih =>
    have hlp : lvl.price ≤ pCap := hp lvl (List.Mem.head rest)
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hpr : ∀ l ∈ rest, l.price ≤ pCap := fun l hm => hp l (List.Mem.tail lvl hm)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    by_cases had0 : a + d ≤ 0
    · have ha0 : a = 0 := by omega
      have hd0 : d = 0 := by omega
      subst ha0; subst hd0
      simp [walkProceeds_zero]
    · by_cases ha0 : a ≤ 0
      · have haz : a = 0 := by omega
        subst haz
        have hdn0 : ¬ d ≤ 0 := by omega
        simp only [Int.zero_add, ExitWidth.walkProceeds, hdn0, ↓reduceIte]
        by_cases hdl : d ≤ lvl.size
        · simp only [hdl, ↓reduceIte, Int.sub_self, walkProceeds_zero, Int.add_zero]
          have hmul := mul_le_mul_of_nonneg_left_int hlp hd
          omega
        · simp only [hdl, ↓reduceIte]
          have hih := ih 0 (d - lvl.size) hpr hsr (by omega) (by omega)
          rw [Int.zero_add, walkProceeds_zero, Int.zero_add] at hih
          have hmul := mul_le_mul_of_nonneg_left_int hlp hls
          have hsplit : lvl.size * pCap + (d - lvl.size) * pCap = d * pCap := by
            rw [← Int.add_mul]; congr 1; omega
          omega
      · simp only [ExitWidth.walkProceeds, had0, ha0, ↓reduceIte]
        by_cases hadl : a + d ≤ lvl.size
        · have hal : a ≤ lvl.size := by omega
          simp only [hadl, hal, ↓reduceIte, Int.sub_self, walkProceeds_zero, Int.add_zero]
          rw [Int.add_mul]
          have hmul := mul_le_mul_of_nonneg_left_int hlp hd
          omega
        · simp only [hadl, ↓reduceIte]
          by_cases hal : a ≤ lvl.size
          · simp only [hal, ↓reduceIte, Int.sub_self, walkProceeds_zero, Int.add_zero]
            have hih := ih 0 (a + d - lvl.size) hpr hsr (by omega) (by omega)
            rw [Int.zero_add, walkProceeds_zero, Int.zero_add] at hih
            have hmul := mul_le_mul_of_nonneg_left_int hlp (by omega : 0 ≤ lvl.size - a)
            have hlin1 : lvl.size * lvl.price = a * lvl.price + (lvl.size - a) * lvl.price := by
              rw [← Int.add_mul]; congr 1; omega
            have hlin2 : (lvl.size - a) * pCap + (a + d - lvl.size) * pCap = d * pCap := by
              rw [← Int.add_mul]; congr 1; omega
            omega
          · simp only [hal, ↓reduceIte]
            have hih := ih (a - lvl.size) d hpr hsr (by omega) hd
            have heq : a + d - lvl.size = (a - lvl.size) + d := by omega
            rw [heq]
            omega

private theorem walkProceeds_tail_le_cons (lvl : ExitWidth.BidLevel)
    (rest : List ExitWidth.BidLevel) (q : Int)
    (hs : ExitWidth.SortedBids (lvl :: rest))
    (hp : ∀ l ∈ lvl :: rest, 0 ≤ l.price ∧ 0 ≤ l.size) (hq : 0 ≤ q) :
    ExitWidth.walkProceeds rest q ≤ ExitWidth.walkProceeds (lvl :: rest) q := by
  by_cases hq0 : q ≤ 0
  · have hqz : q = 0 := by omega
    subst hqz
    simp [walkProceeds_zero]
  · simp only [ExitWidth.walkProceeds, hq0, ↓reduceIte]
    have hlp : 0 ≤ lvl.price := (hp lvl (List.Mem.head rest)).1
    have hls : 0 ≤ lvl.size := (hp lvl (List.Mem.head rest)).2
    have hcapTail : ∀ x ∈ rest, x.price ≤ lvl.price := sortedBids_head_ge_all hs
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => (hp x (List.Mem.tail lvl hx)).2
    let take := if q ≤ lvl.size then q else lvl.size
    have htk0 : 0 ≤ take := by dsimp only [take]; split <;> omega
    have hrem0 : 0 ≤ q - take := by dsimp only [take]; split <;> omega
    have hcap := walkProceeds_marginal_cap rest lvl.price (q - take) take hlp hcapTail hsr hrem0 htk0
    have hsum : (q - take) + take = q := by omega
    rw [hsum] at hcap
    change ExitWidth.walkProceeds rest q ≤ take * lvl.price + ExitWidth.walkProceeds rest (q - take)
    omega

private theorem bookThinner_proceeds_le {b1 b2 : List ExitWidth.BidLevel}
    (ht : BookThinner b1 b2) (hs : ExitWidth.SortedBids b1)
    (hp : ∀ l ∈ b1, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → ExitWidth.walkProceeds b1 q ≤ ExitWidth.walkProceeds b2 q := by
  induction ht with
  | nil => intro q _; simp [ExitWidth.walkProceeds]
  | @cons l1 l2 r1 r2 hprice hsz _ ih =>
    intro q hq
    have hsortedTail : ExitWidth.SortedBids r1 := sortedBids_tail hs
    have hcapTail : ∀ x ∈ r1, x.price ≤ l1.price := sortedBids_head_ge_all hs
    have hp1 : 0 ≤ l1.price := (hp l1 (List.Mem.head r1)).1
    have hpr1 : ∀ x ∈ r1, 0 ≤ x.price ∧ 0 ≤ x.size := fun x hx => hp x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    simp only [ExitWidth.walkProceeds]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by dsimp only [take2]; split <;> omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hcap := walkProceeds_marginal_cap r1 l1.price (q - take2) (take2 - take1)
        hp1 hcapTail (fun x hx => (hpr1 x hx).2) hq2Nonneg (by omega)
      have hih := ih hsortedTail hpr1 hsr2 (q - take2) hq2Nonneg
      have hlin : take1 * l1.price + (take2 - take1) * l1.price = take2 * l2.price := by
        rw [← Int.add_mul, hprice]; congr 1; omega
      change take1 * l1.price + ExitWidth.walkProceeds r1 (q - take1) ≤
        take2 * l2.price + ExitWidth.walkProceeds r2 (q - take2)
      rw [hdecomp]
      omega

private theorem consumePrefix_shift_proceeds_le (book : List ExitWidth.BidLevel)
    (hs : ExitWidth.SortedBids book) (hp : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) :
    ∀ (a1 a2 q : Int), 0 ≤ a1 → a1 ≤ a2 → 0 ≤ q →
      ExitWidth.walkProceeds (consumePrefix book a2) q ≤
        ExitWidth.walkProceeds (consumePrefix book a1) q := by
  induction book with
  | nil => intro a1 a2 q _ _ _; simp [consumePrefix, ExitWidth.walkProceeds]
  | cons lvl rest ih =>
    intro a1 a2 q ha1 haLe hq
    have hlv := hp lvl (List.Mem.head rest)
    have hsr : ExitWidth.SortedBids rest := sortedBids_tail hs
    have hpr : ∀ x ∈ rest, 0 ≤ x.price ∧ 0 ≤ x.size := fun x hx => hp x (List.Mem.tail lvl hx)
    simp only [consumePrefix]
    by_cases h10 : a1 ≤ 0
    · simp only [h10, ↓reduceIte]
      by_cases h20 : a2 ≤ 0
      · simp only [h20, ↓reduceIte]; exact Int.le_refl _
      · simp only [h20, ↓reduceIte]
        by_cases h2l : a2 < lvl.size
        · simp only [h2l, ↓reduceIte]
          have hthin : BookThinner ({ price := lvl.price, size := lvl.size - a2 } :: rest)
              (lvl :: rest) :=
            BookThinner.cons rfl (by dsimp; omega) (bookThinner_refl rest)
          have hnn1 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a2 } :: rest),
              0 ≤ x.price ∧ 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => exact ⟨hlv.1, by dsimp; omega⟩
            | tail _ hm => exact hpr x hm
          exact bookThinner_proceeds_le hthin (sortedBids_with_head_size hs) hnn1
            (fun x hx => (hp x hx).2) q hq
        · simp only [h2l, ↓reduceIte]
          have hih := ih hsr hpr 0 (a2 - lvl.size) q (by omega) (by omega) hq
          rw [consumePrefix_zero] at hih
          exact Int.le_trans hih (walkProceeds_tail_le_cons lvl rest q hs hp hq)
    · have h20 : ¬ a2 ≤ 0 := by omega
      simp only [h10, h20, ↓reduceIte]
      by_cases h1l : a1 < lvl.size
      · simp only [h1l, ↓reduceIte]
        have hnn1 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a1 } :: rest),
            0 ≤ x.price ∧ 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => exact ⟨hlv.1, by dsimp; omega⟩
          | tail _ hm => exact hpr x hm
        by_cases h2l : a2 < lvl.size
        · simp only [h2l, ↓reduceIte]
          have hthin : BookThinner ({ price := lvl.price, size := lvl.size - a2 } :: rest)
              ({ price := lvl.price, size := lvl.size - a1 } :: rest) :=
            BookThinner.cons rfl (by dsimp; omega) (bookThinner_refl rest)
          have hnn2 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a2 } :: rest),
              0 ≤ x.price ∧ 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => exact ⟨hlv.1, by dsimp; omega⟩
            | tail _ hm => exact hpr x hm
          exact bookThinner_proceeds_le hthin (sortedBids_with_head_size hs) hnn2
            (fun x hx => (hnn1 x hx).2) q hq
        · simp only [h2l, ↓reduceIte]
          have hih := ih hsr hpr 0 (a2 - lvl.size) q (by omega) (by omega) hq
          rw [consumePrefix_zero] at hih
          exact Int.le_trans hih
            (walkProceeds_tail_le_cons { price := lvl.price, size := lvl.size - a1 } rest q
              (sortedBids_with_head_size hs) hnn1 hq)
      · have h2l : ¬ a2 < lvl.size := by omega
        simp only [h1l, h2l, ↓reduceIte]
        exact ih hsr hpr (a1 - lvl.size) (a2 - lvl.size) q (by omega) (by omega) hq

private theorem bookThinner_consumePrefix_proceeds_le {b1 b2 : List ExitWidth.BidLevel}
    (ht : BookThinner b1 b2) (hs1 : ExitWidth.SortedBids b1)
    (hp1 : ∀ l ∈ b1, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hp2 : ∀ l ∈ b2, 0 ≤ l.price ∧ 0 ≤ l.size) :
    ∀ (a q : Int), 0 ≤ a → 0 ≤ q →
      ExitWidth.walkProceeds (consumePrefix b1 a) q ≤
        ExitWidth.walkProceeds (consumePrefix b2 a) q := by
  induction ht with
  | nil => intro a q _ _; simp [consumePrefix, ExitWidth.walkProceeds]
  | @cons l1 l2 r1 r2 hprice hsz hrest ih =>
    intro a q ha hq
    have hsr1 : ExitWidth.SortedBids r1 := sortedBids_tail hs1
    have hpr1 : ∀ x ∈ r1, 0 ≤ x.price ∧ 0 ≤ x.size := fun x hx => hp1 x (List.Mem.tail l1 hx)
    have hpr2 : ∀ x ∈ r2, 0 ≤ x.price ∧ 0 ≤ x.size := fun x hx => hp2 x (List.Mem.tail l2 hx)
    have hlv1 := hp1 l1 (List.Mem.head r1)
    have hlv2 := hp2 l2 (List.Mem.head r2)
    by_cases ha0 : a ≤ 0
    · simp only [consumePrefix, ha0, ↓reduceIte]
      exact bookThinner_proceeds_le (BookThinner.cons hprice hsz hrest) hs1 hp1
        (fun x hx => (hp2 x hx).2) q hq
    · simp only [consumePrefix, ha0, ↓reduceIte]
      by_cases ha1 : a < l1.size
      · have ha2 : a < l2.size := by omega
        simp only [ha1, ha2, ↓reduceIte]
        have hthin : BookThinner ({ price := l1.price, size := l1.size - a } :: r1)
            ({ price := l2.price, size := l2.size - a } :: r2) :=
          BookThinner.cons hprice (by dsimp; omega) hrest
        have hnn1 : ∀ x ∈ ({ price := l1.price, size := l1.size - a } :: r1),
            0 ≤ x.price ∧ 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => exact ⟨hlv1.1, by dsimp; omega⟩
          | tail _ hm => exact hpr1 x hm
        have hnn2 : ∀ x ∈ ({ price := l2.price, size := l2.size - a } :: r2), 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => dsimp; omega
          | tail _ hm => exact (hpr2 x hm).2
        exact bookThinner_proceeds_le hthin (sortedBids_with_head_size hs1) hnn1 hnn2 q hq
      · simp only [ha1, ↓reduceIte]
        by_cases ha2 : a < l2.size
        · simp only [ha2, ↓reduceIte]
          have h1 := consumePrefix_shift_proceeds_le r1 hsr1 hpr1 0 (a - l1.size) q
            (by omega) (by omega) hq
          rw [consumePrefix_zero] at h1
          have h2 := bookThinner_proceeds_le hrest hsr1 hpr1 (fun x hx => (hpr2 x hx).2) q hq
          have hs2 : ExitWidth.SortedBids (l2 :: r2) :=
            bookThinner_sorted (BookThinner.cons hprice hsz hrest) hs1
          have hnn2 : ∀ x ∈ ({ price := l2.price, size := l2.size - a } :: r2),
              0 ≤ x.price ∧ 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => exact ⟨hlv2.1, by dsimp; omega⟩
            | tail _ hm => exact hpr2 x hm
          have h3 := walkProceeds_tail_le_cons { price := l2.price, size := l2.size - a } r2 q
            (sortedBids_with_head_size hs2) hnn2 hq
          exact Int.le_trans (Int.le_trans h1 h2) h3
        · simp only [ha2, ↓reduceIte]
          have h1 := consumePrefix_shift_proceeds_le r1 hsr1 hpr1 (a - l2.size) (a - l1.size) q
            (by omega) (by omega) hq
          have h2 := ih hsr1 hpr1 hpr2 (a - l2.size) q (by omega) hq
          exact Int.le_trans h1 h2

private def totalSize : List ExitWidth.BidLevel → Int
  | [] => 0
  | lvl :: rest => lvl.size + totalSize rest

private theorem totalSize_nonneg {book : List ExitWidth.BidLevel}
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) : 0 ≤ totalSize book := by
  induction book with
  | nil => exact Int.le_refl 0
  | cons lvl rest ih =>
    simp only [totalSize]
    have h1 := hsizes lvl (List.Mem.head rest)
    have h2 := ih (fun x hx => hsizes x (List.Mem.tail lvl hx))
    omega

private theorem walkFilled_zero (book : List ExitWidth.BidLevel) :
    ExitWidth.walkFilled book 0 = 0 := by
  cases book <;> simp [ExitWidth.walkFilled]

private theorem walkFilled_eq_min_totalSize (book : List ExitWidth.BidLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q →
      ExitWidth.walkFilled book q = if q ≤ totalSize book then q else totalSize book := by
  induction book with
  | nil =>
    intro q hq
    simp only [ExitWidth.walkFilled, totalSize]
    by_cases h0 : q ≤ 0
    · simp only [h0, ↓reduceIte]; omega
    · simp only [h0, ↓reduceIte]
  | cons lvl rest ih =>
    intro q hq
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    have htsr : 0 ≤ totalSize rest := totalSize_nonneg hsr
    simp only [ExitWidth.walkFilled, totalSize]
    by_cases hq0 : q ≤ 0
    · have hle : q ≤ lvl.size + totalSize rest := by omega
      simp only [hq0, hle, ↓reduceIte]
      omega
    · simp only [hq0, ↓reduceIte]
      by_cases hql : q ≤ lvl.size
      · have hle : q ≤ lvl.size + totalSize rest := by omega
        simp only [hql, hle, ↓reduceIte, Int.sub_self, walkFilled_zero]
        omega
      · simp only [hql, ↓reduceIte]
        have hih := ih hsr (q - lvl.size) (by omega)
        rw [hih]
        by_cases hrem : q - lvl.size ≤ totalSize rest
        · have hle : q ≤ lvl.size + totalSize rest := by omega
          simp only [hrem, hle, ↓reduceIte]
          omega
        · have hnotLe : ¬ q ≤ lvl.size + totalSize rest := by omega
          simp only [hrem, hnotLe, ↓reduceIte]

private theorem consumePrefix_sizes_nonneg (book : List ExitWidth.BidLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ a : Int, 0 ≤ a → ∀ l ∈ consumePrefix book a, 0 ≤ l.size := by
  induction book with
  | nil => intro a _ l hl; cases hl
  | cons lvl rest ih =>
    intro a ha l hl
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    simp only [consumePrefix] at hl
    by_cases ha0 : a ≤ 0
    · simp only [ha0, ↓reduceIte] at hl
      exact hsizes l hl
    · simp only [ha0, ↓reduceIte] at hl
      by_cases hal : a < lvl.size
      · simp only [hal, ↓reduceIte] at hl
        cases hl with
        | head => dsimp; omega
        | tail _ hm => exact hsr l hm
      · simp only [hal, ↓reduceIte] at hl
        exact ih hsr (a - lvl.size) (by omega) l hl

private theorem totalSize_consumePrefix (book : List ExitWidth.BidLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ a : Int, 0 ≤ a → totalSize (consumePrefix book a) = posPart (totalSize book - a) := by
  induction book with
  | nil =>
    intro a ha
    simp only [consumePrefix, totalSize, posPart]
    by_cases h0 : 0 ≤ 0 - a
    · simp only [h0, ↓reduceIte]; omega
    · simp only [h0, ↓reduceIte]
  | cons lvl rest ih =>
    intro a ha
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    have htsr : 0 ≤ totalSize rest := totalSize_nonneg hsr
    simp only [consumePrefix]
    by_cases ha0 : a ≤ 0
    · have hnn : 0 ≤ lvl.size + totalSize rest - a := by omega
      simp only [ha0, ↓reduceIte, totalSize, posPart, hnn]
      omega
    · simp only [ha0, ↓reduceIte]
      by_cases hal : a < lvl.size
      · have hnn : 0 ≤ lvl.size + totalSize rest - a := by omega
        simp only [hal, ↓reduceIte, totalSize, posPart, hnn]
        omega
      · simp only [hal, ↓reduceIte]
        rw [ih hsr (a - lvl.size) (by omega)]
        simp only [totalSize]
        congr 1
        omega

private theorem bookThinner_totalSize_le {b1 b2 : List ExitWidth.BidLevel}
    (ht : BookThinner b1 b2) : totalSize b1 ≤ totalSize b2 := by
  induction ht with
  | nil => exact Int.le_refl 0
  | cons _ hsz _ ih => simp only [totalSize]; omega

private theorem scaleBookVec_sorted (dScale : Int) (ds : List Int) (book : List ExitWidth.BidLevel)
    (hs : ExitWidth.SortedBids book) :
    ExitWidth.SortedBids (scaleBookVec dScale ds book) := by
  induction ds generalizing book with
  | nil =>
    simp only [scaleBookVec]
    exact ExitWidth.SortedBids.nil
  | cons d ds' ih =>
    cases book with
    | nil =>
      simp only [scaleBookVec]
      exact ExitWidth.SortedBids.nil
    | cons l1 rest =>
      cases rest with
      | nil =>
        cases ds' <;> simp only [scaleBookVec] <;> exact ExitWidth.SortedBids.single _
      | cons l2 tl =>
        cases ds' with
        | nil =>
          simp only [scaleBookVec]
          exact ExitWidth.SortedBids.single _
        | cons d2 ds'' =>
          cases hs with
          | cons hle hs' =>
            simp only [scaleBookVec]
            exact ExitWidth.SortedBids.cons hle (ih (l2 :: tl) hs')

private theorem scaleBookVec_thinner (dScale : Int) {dsMin dsTrue : List Int}
    (hret : RetentionDominates dsMin dsTrue) (hdScale : 0 < dScale) :
    ∀ (book : List ExitWidth.BidLevel), (∀ l ∈ book, 0 ≤ l.size) →
      BookThinner (scaleBookVec dScale dsMin book) (scaleBookVec dScale dsTrue book) := by
  induction hret with
  | nil =>
    intro book _
    simp only [scaleBookVec]
    exact BookThinner.nil
  | @cons a b xs ys _ hab _ ih =>
    intro book hsizes
    cases book with
    | nil =>
      simp only [scaleBookVec]
      exact BookThinner.nil
    | cons l rest =>
      simp only [scaleBookVec]
      have hl : 0 ≤ l.size := hsizes l (List.Mem.head rest)
      refine BookThinner.cons rfl ?_ (ih rest (fun x hx => hsizes x (List.Mem.tail l hx)))
      exact Int.ediv_le_ediv hdScale (mul_le_mul_of_nonneg_left_int hab hl)

private theorem retention_nonneg {dsMin dsTrue : List Int} (hret : RetentionDominates dsMin dsTrue) :
    (∀ d ∈ dsMin, 0 ≤ d) ∧ (∀ d ∈ dsTrue, 0 ≤ d) := by
  induction hret with
  | nil => exact ⟨(fun _ h => nomatch h), (fun _ h => nomatch h)⟩
  | cons ha hab _ ih =>
    refine ⟨?_, ?_⟩
    · intro d hd
      cases hd with
      | head => exact ha
      | tail _ hm => exact ih.1 d hm
    · intro d hd
      cases hd with
      | head => omega
      | tail _ hm => exact ih.2 d hm

private theorem scaleBookVec_nonneg (dScale : Int) (ds : List Int) (book : List ExitWidth.BidLevel)
    (hdScale : 0 < dScale) (hds : ∀ d ∈ ds, 0 ≤ d)
    (hp : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) :
    ∀ l ∈ scaleBookVec dScale ds book, 0 ≤ l.price ∧ 0 ≤ l.size := by
  induction ds generalizing book with
  | nil =>
    intro l hl
    simp only [scaleBookVec] at hl
    cases hl
  | cons d ds' ih =>
    cases book with
    | nil =>
      intro l hl
      simp only [scaleBookVec] at hl
      cases hl
    | cons x rest =>
      intro l hl
      simp only [scaleBookVec] at hl
      cases hl with
      | head =>
        have hx := hp x (List.Mem.head rest)
        have hd0 := hds d (List.Mem.head ds')
        exact ⟨hx.1, Int.ediv_nonneg (Int.mul_nonneg hx.2 hd0) (by omega)⟩
      | tail _ hm =>
        exact ih rest (fun y hy => hds y (List.Mem.tail d hy))
          (fun y hy => hp y (List.Mem.tail x hy)) l hm

-- =============================================================================
-- Private Quorum Interval-STL Helpers (Theorem 6)
-- =============================================================================

private theorem samplesWidened_length {xs ys : List ProofOfClose.OracleSample}
    (hw : ProofOfClose.SamplesWidened xs ys) : xs.length = ys.length := by
  induction hw with
  | nil => rfl
  | cons _ _ ih => simp [ih]

private theorem countCertYes_widened_le (K : Int) {xs ys : List ProofOfClose.OracleSample}
    (hw : ProofOfClose.SamplesWidened xs ys) :
    countCertYes K ys ≤ countCertYes K xs := by
  induction hw with
  | nil => exact Nat.le_refl 0
  | @cons s s' _ _ hs _ ih =>
    simp only [countCertYes]
    rcases hs with ⟨hp, hmiss | ⟨hm, hc⟩⟩
    · split
      · rename_i hcond
        have : false = true := hcond.1.symm.trans hmiss
        exact Bool.noConfusion this
      · split <;> omega
    · split
      · rename_i hcond
        have hcondX : s.missing = false ∧ K < s.price - s.conf := ⟨hm, by omega⟩
        simp only [hcondX, and_self, ↓reduceIte]
        omega
      · split <;> omega

private theorem countCertNo_widened_le (K : Int) {xs ys : List ProofOfClose.OracleSample}
    (hw : ProofOfClose.SamplesWidened xs ys) :
    countCertNo K ys ≤ countCertNo K xs := by
  induction hw with
  | nil => exact Nat.le_refl 0
  | @cons s s' _ _ hs _ ih =>
    simp only [countCertNo]
    rcases hs with ⟨hp, hmiss | ⟨hm, hc⟩⟩
    · split
      · rename_i hcond
        have : false = true := hcond.1.symm.trans hmiss
        exact Bool.noConfusion this
      · split <;> omega
    · split
      · rename_i hcond
        have hcondX : s.missing = false ∧ s.price + s.conf ≤ K := ⟨hm, by omega⟩
        simp only [hcondX, and_self, ↓reduceIte]
        omega
      · split <;> omega

private theorem countCert_disjoint_le_length (K : Int) (xs : List ProofOfClose.OracleSample)
    (hconf : ∀ s ∈ xs, 0 ≤ s.conf) :
    countCertYes K xs + countCertNo K xs ≤ xs.length := by
  induction xs with
  | nil => simp [countCertYes, countCertNo]
  | cons s rest ih =>
    have hc : 0 ≤ s.conf := hconf s (List.Mem.head rest)
    have hih := ih (fun x hx => hconf x (List.Mem.tail s hx))
    simp only [countCertYes, countCertNo, List.length_cons]
    split <;> split <;> omega

-- =============================================================================
-- Private Short-Side Ask Orderbook Dominance Helpers (Theorem 9)
-- =============================================================================

private inductive AskBookThinner : List ExitWidth.AskLevel → List ExitWidth.AskLevel → Prop
  | nil : AskBookThinner [] []
  | cons {l1 l2 : ExitWidth.AskLevel} {r1 r2 : List ExitWidth.AskLevel} :
      l1.price = l2.price → l1.size ≤ l2.size →
      AskBookThinner r1 r2 → AskBookThinner (l1 :: r1) (l2 :: r2)

private theorem askBookThinner_refl (book : List ExitWidth.AskLevel) : AskBookThinner book book := by
  induction book with
  | nil => exact AskBookThinner.nil
  | cons l rest ih => exact AskBookThinner.cons rfl (Int.le_refl l.size) ih

private theorem sortedAsks_head_le_all {l : ExitWidth.AskLevel} {rest : List ExitWidth.AskLevel}
    (hs : ExitWidth.SortedAsks (l :: rest)) : ∀ x ∈ rest, l.price ≤ x.price := by
  induction rest generalizing l with
  | nil => intro x hx; cases hx
  | cons l2 tl ih =>
    cases hs with
    | cons hle hrest =>
      intro x hx
      cases hx with
      | head => exact hle
      | tail _ hmem => exact Int.le_trans hle (ih hrest x hmem)

private theorem sortedAsks_tail {l : ExitWidth.AskLevel} {rest : List ExitWidth.AskLevel}
    (hs : ExitWidth.SortedAsks (l :: rest)) : ExitWidth.SortedAsks rest := by
  cases hs with
  | single => exact ExitWidth.SortedAsks.nil
  | cons _ hrest => exact hrest

private theorem sortedAsks_with_head_size {l : ExitWidth.AskLevel}
    {rest : List ExitWidth.AskLevel} {s : Int} (hs : ExitWidth.SortedAsks (l :: rest)) :
    ExitWidth.SortedAsks ({ price := l.price, size := s } :: rest) := by
  cases hs with
  | single => exact ExitWidth.SortedAsks.single _
  | cons hle hrest => exact ExitWidth.SortedAsks.cons hle hrest

private theorem askBookThinner_sorted {b1 b2 : List ExitWidth.AskLevel}
    (ht : AskBookThinner b1 b2) (hs : ExitWidth.SortedAsks b1) : ExitWidth.SortedAsks b2 := by
  induction ht with
  | nil => exact ExitWidth.SortedAsks.nil
  | @cons l1 l2 r1 r2 hprice _ hrest ih =>
    cases hrest with
    | nil => exact ExitWidth.SortedAsks.single l2
    | @cons l1' l2' r1' r2' hprice' hsz' hrest' =>
      cases hs with
      | cons hle hs' =>
        have hle2 : l2.price ≤ l2'.price := by omega
        exact ExitWidth.SortedAsks.cons hle2 (ih hs')

private def totalAskSize : List ExitWidth.AskLevel → Int
  | [] => 0
  | lvl :: rest => lvl.size + totalAskSize rest

private theorem totalAskSize_nonneg {book : List ExitWidth.AskLevel}
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) : 0 ≤ totalAskSize book := by
  induction book with
  | nil => exact Int.le_refl 0
  | cons lvl rest ih =>
    simp only [totalAskSize]
    have h1 := hsizes lvl (List.Mem.head rest)
    have h2 := ih (fun x hx => hsizes x (List.Mem.tail lvl hx))
    omega

private theorem walkAskCost_zero (book : List ExitWidth.AskLevel) :
    ExitWidth.walkAskCost book 0 = 0 := by
  cases book <;> simp [ExitWidth.walkAskCost]

private theorem walkAskFilled_zero (book : List ExitWidth.AskLevel) :
    ExitWidth.walkAskFilled book 0 = 0 := by
  cases book <;> simp [ExitWidth.walkAskFilled]

private theorem consumeAskPrefix_zero (book : List ExitWidth.AskLevel) :
    consumeAskPrefix book 0 = book := by
  cases book <;> simp [consumeAskPrefix]

private theorem walkAskFilled_eq_min_totalAskSize (book : List ExitWidth.AskLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q →
      ExitWidth.walkAskFilled book q = if q ≤ totalAskSize book then q else totalAskSize book := by
  induction book with
  | nil =>
    intro q hq
    simp only [ExitWidth.walkAskFilled, totalAskSize]
    by_cases h0 : q ≤ 0
    · simp only [h0, ↓reduceIte]; omega
    · simp only [h0, ↓reduceIte]
  | cons lvl rest ih =>
    intro q hq
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    have htsr : 0 ≤ totalAskSize rest := totalAskSize_nonneg hsr
    simp only [ExitWidth.walkAskFilled, totalAskSize]
    by_cases hq0 : q ≤ 0
    · have hle : q ≤ lvl.size + totalAskSize rest := by omega
      simp only [hq0, hle, ↓reduceIte]
      omega
    · simp only [hq0, ↓reduceIte]
      by_cases hql : q ≤ lvl.size
      · have hle : q ≤ lvl.size + totalAskSize rest := by omega
        simp only [hql, hle, ↓reduceIte, Int.sub_self, walkAskFilled_zero]
        omega
      · simp only [hql, ↓reduceIte]
        have hih := ih hsr (q - lvl.size) (by omega)
        rw [hih]
        by_cases hrem : q - lvl.size ≤ totalAskSize rest
        · have hle : q ≤ lvl.size + totalAskSize rest := by omega
          simp only [hrem, hle, ↓reduceIte]
          omega
        · have hnotLe : ¬ q ≤ lvl.size + totalAskSize rest := by omega
          simp only [hrem, hnotLe, ↓reduceIte]

private theorem consumeAskPrefix_sizes_nonneg (book : List ExitWidth.AskLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ a : Int, 0 ≤ a → ∀ l ∈ consumeAskPrefix book a, 0 ≤ l.size := by
  induction book with
  | nil => intro a _ l hl; cases hl
  | cons lvl rest ih =>
    intro a ha l hl
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    simp only [consumeAskPrefix] at hl
    by_cases ha0 : a ≤ 0
    · simp only [ha0, ↓reduceIte] at hl
      exact hsizes l hl
    · simp only [ha0, ↓reduceIte] at hl
      by_cases hal : a < lvl.size
      · simp only [hal, ↓reduceIte] at hl
        cases hl with
        | head => dsimp; omega
        | tail _ hm => exact hsr l hm
      · simp only [hal, ↓reduceIte] at hl
        exact ih hsr (a - lvl.size) (by omega) l hl

private theorem totalAskSize_consumeAskPrefix (book : List ExitWidth.AskLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ a : Int, 0 ≤ a → totalAskSize (consumeAskPrefix book a) = posPart (totalAskSize book - a) := by
  induction book with
  | nil =>
    intro a ha
    simp only [consumeAskPrefix, totalAskSize, posPart]
    by_cases h0 : 0 ≤ 0 - a
    · simp only [h0, ↓reduceIte]; omega
    · simp only [h0, ↓reduceIte]
  | cons lvl rest ih =>
    intro a ha
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    have htsr : 0 ≤ totalAskSize rest := totalAskSize_nonneg hsr
    simp only [consumeAskPrefix]
    by_cases ha0 : a ≤ 0
    · have hnn : 0 ≤ lvl.size + totalAskSize rest - a := by omega
      simp only [ha0, ↓reduceIte, totalAskSize, posPart, hnn]
      omega
    · simp only [ha0, ↓reduceIte]
      by_cases hal : a < lvl.size
      · have hnn : 0 ≤ lvl.size + totalAskSize rest - a := by omega
        simp only [hal, ↓reduceIte, totalAskSize, posPart, hnn]
        omega
      · simp only [hal, ↓reduceIte]
        rw [ih hsr (a - lvl.size) (by omega)]
        simp only [totalAskSize]
        congr 1
        omega

private theorem totalAskSize_consumeAskPrefix_le (book : List ExitWidth.AskLevel)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) (a : Int) (ha : 0 ≤ a) :
    totalAskSize (consumeAskPrefix book a) ≤ totalAskSize book := by
  rw [totalAskSize_consumeAskPrefix book hsizes a ha]
  have hts : 0 ≤ totalAskSize book := totalAskSize_nonneg hsizes
  simp only [posPart]
  split <;> omega

private theorem askBookThinner_totalAskSize_le {b1 b2 : List ExitWidth.AskLevel}
    (ht : AskBookThinner b1 b2) : totalAskSize b1 ≤ totalAskSize b2 := by
  induction ht with
  | nil => exact Int.le_refl 0
  | cons _ hsz _ ih => simp only [totalAskSize]; omega

private theorem walkAskCost_marginal_floor (book : List ExitWidth.AskLevel) (pFloor a d : Int)
    (hp : ∀ l ∈ book, pFloor ≤ l.price) (hsizes : ∀ l ∈ book, 0 ≤ l.size)
    (ha : 0 ≤ a) (hd : 0 ≤ d) (htot : a + d ≤ totalAskSize book) :
    ExitWidth.walkAskCost book a + d * pFloor ≤ ExitWidth.walkAskCost book (a + d) := by
  induction book generalizing a d with
  | nil =>
    simp only [totalAskSize] at htot
    have ha0 : a = 0 := by omega
    have hd0 : d = 0 := by omega
    subst ha0; subst hd0
    simp [ExitWidth.walkAskCost]
  | cons lvl rest ih =>
    have hlp : pFloor ≤ lvl.price := hp lvl (List.Mem.head rest)
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hpr : ∀ l ∈ rest, pFloor ≤ l.price := fun l hm => hp l (List.Mem.tail lvl hm)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    simp only [totalAskSize] at htot
    by_cases had0 : a + d ≤ 0
    · have ha0 : a = 0 := by omega
      have hd0 : d = 0 := by omega
      subst ha0; subst hd0
      simp [walkAskCost_zero]
    · by_cases ha0 : a ≤ 0
      · have haz : a = 0 := by omega
        subst haz
        have hdn0 : ¬ d ≤ 0 := by omega
        simp only [Int.zero_add, ExitWidth.walkAskCost, hdn0, ↓reduceIte]
        by_cases hdl : d ≤ lvl.size
        · simp only [hdl, ↓reduceIte, Int.sub_self, walkAskCost_zero, Int.add_zero]
          have hmul := mul_le_mul_of_nonneg_left_int hlp hd
          omega
        · simp only [hdl, ↓reduceIte]
          have hih := ih 0 (d - lvl.size) hpr hsr (by omega) (by omega) (by omega)
          rw [Int.zero_add, walkAskCost_zero, Int.zero_add] at hih
          have hmul := mul_le_mul_of_nonneg_left_int hlp hls
          have hsplit : lvl.size * pFloor + (d - lvl.size) * pFloor = d * pFloor := by
            rw [← Int.add_mul]; congr 1; omega
          omega
      · simp only [ExitWidth.walkAskCost, had0, ha0, ↓reduceIte]
        by_cases hadl : a + d ≤ lvl.size
        · have hal : a ≤ lvl.size := by omega
          simp only [hadl, hal, ↓reduceIte, Int.sub_self, walkAskCost_zero, Int.add_zero]
          rw [Int.add_mul]
          have hmul := mul_le_mul_of_nonneg_left_int hlp hd
          omega
        · simp only [hadl, ↓reduceIte]
          by_cases hal : a ≤ lvl.size
          · simp only [hal, ↓reduceIte, Int.sub_self, walkAskCost_zero, Int.add_zero]
            have hih := ih 0 (a + d - lvl.size) hpr hsr (by omega) (by omega) (by omega)
            rw [Int.zero_add, walkAskCost_zero, Int.zero_add] at hih
            have hmul := mul_le_mul_of_nonneg_left_int hlp (by omega : 0 ≤ lvl.size - a)
            have hlin1 : lvl.size * lvl.price = a * lvl.price + (lvl.size - a) * lvl.price := by
              rw [← Int.add_mul]; congr 1; omega
            have hlin2 : (lvl.size - a) * pFloor + (a + d - lvl.size) * pFloor = d * pFloor := by
              rw [← Int.add_mul]; congr 1; omega
            omega
          · simp only [hal, ↓reduceIte]
            have hih := ih (a - lvl.size) d hpr hsr (by omega) hd (by omega)
            have heq : a + d - lvl.size = (a - lvl.size) + d := by omega
            rw [heq]
            omega

private theorem walkAskCost_cons_le_tail (lvl : ExitWidth.AskLevel)
    (rest : List ExitWidth.AskLevel) (q : Int)
    (hs : ExitWidth.SortedAsks (lvl :: rest))
    (hsizes : ∀ l ∈ lvl :: rest, 0 ≤ l.size) (hq : 0 ≤ q) (htot : q ≤ totalAskSize rest) :
    ExitWidth.walkAskCost (lvl :: rest) q ≤ ExitWidth.walkAskCost rest q := by
  by_cases hq0 : q ≤ 0
  · have hqz : q = 0 := by omega
    subst hqz
    simp [walkAskCost_zero]
  · simp only [ExitWidth.walkAskCost, hq0, ↓reduceIte]
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hfloorTail : ∀ x ∈ rest, lvl.price ≤ x.price := sortedAsks_head_le_all hs
    have hsr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    let take := if q ≤ lvl.size then q else lvl.size
    have htk0 : 0 ≤ take := by dsimp only [take]; split <;> omega
    have hrem0 : 0 ≤ q - take := by dsimp only [take]; split <;> omega
    have hfloor := walkAskCost_marginal_floor rest lvl.price (q - take) take
      hfloorTail hsr hrem0 htk0 (by omega)
    have hsum : (q - take) + take = q := by omega
    rw [hsum] at hfloor
    change take * lvl.price + ExitWidth.walkAskCost rest (q - take) ≤ ExitWidth.walkAskCost rest q
    omega

private theorem askBookThinner_cost_ge {b1 b2 : List ExitWidth.AskLevel}
    (ht : AskBookThinner b1 b2) (hs : ExitWidth.SortedAsks b1)
    (hs1 : ∀ l ∈ b1, 0 ≤ l.size) (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → q ≤ totalAskSize b1 →
      ExitWidth.walkAskCost b2 q ≤ ExitWidth.walkAskCost b1 q := by
  induction ht with
  | nil =>
    intro q hq htot
    simp only [totalAskSize] at htot
    have hqz : q = 0 := by omega
    subst hqz
    simp [ExitWidth.walkAskCost]
  | @cons l1 l2 r1 r2 hprice hsz _ ih =>
    intro q hq htot
    have hsortedTail : ExitWidth.SortedAsks r1 := sortedAsks_tail hs
    have hfloorTail : ∀ x ∈ r1, l1.price ≤ x.price := sortedAsks_head_le_all hs
    have hsr1 : ∀ x ∈ r1, 0 ≤ x.size := fun x hx => hs1 x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    have htsr1 : 0 ≤ totalAskSize r1 := totalAskSize_nonneg hsr1
    simp only [totalAskSize] at htot
    simp only [ExitWidth.walkAskCost]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by dsimp only [take2]; split <;> omega
      have hrem1Le : q - take1 ≤ totalAskSize r1 := by dsimp only [take1]; split <;> omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hfloor := walkAskCost_marginal_floor r1 l1.price (q - take2) (take2 - take1)
        hfloorTail hsr1 hq2Nonneg (by omega) (by omega)
      have hih := ih hsortedTail hsr1 hsr2 (q - take2) hq2Nonneg (by omega)
      have hlin : take1 * l1.price + (take2 - take1) * l1.price = take2 * l2.price := by
        rw [← Int.add_mul, hprice]; congr 1; omega
      change take2 * l2.price + ExitWidth.walkAskCost r2 (q - take2) ≤
        take1 * l1.price + ExitWidth.walkAskCost r1 (q - take1)
      rw [hdecomp]
      omega

private theorem consumeAskPrefix_shift_cost_ge (book : List ExitWidth.AskLevel)
    (hs : ExitWidth.SortedAsks book) (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    ∀ (a1 a2 q : Int), 0 ≤ a1 → a1 ≤ a2 → 0 ≤ q →
      q ≤ totalAskSize (consumeAskPrefix book a2) →
      ExitWidth.walkAskCost (consumeAskPrefix book a1) q ≤
        ExitWidth.walkAskCost (consumeAskPrefix book a2) q := by
  induction book with
  | nil =>
    intro a1 a2 q _ _ hq htot
    simp only [consumeAskPrefix, totalAskSize] at htot ⊢
    have hqz : q = 0 := by omega
    subst hqz
    simp [ExitWidth.walkAskCost]
  | cons lvl rest ih =>
    intro a1 a2 q ha1 haLe hq htot
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ExitWidth.SortedAsks rest := sortedAsks_tail hs
    have hszr : ∀ x ∈ rest, 0 ≤ x.size := fun x hx => hsizes x (List.Mem.tail lvl hx)
    simp only [consumeAskPrefix] at htot ⊢
    by_cases h10 : a1 ≤ 0
    · simp only [h10, ↓reduceIte]
      by_cases h20 : a2 ≤ 0
      · simp only [h20, ↓reduceIte]; exact Int.le_refl _
      · simp only [h20, ↓reduceIte] at htot ⊢
        by_cases h2l : a2 < lvl.size
        · simp only [h2l, ↓reduceIte] at htot ⊢
          have hthin : AskBookThinner ({ price := lvl.price, size := lvl.size - a2 } :: rest)
              (lvl :: rest) :=
            AskBookThinner.cons rfl (by dsimp; omega) (askBookThinner_refl rest)
          have hnn1 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a2 } :: rest), 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => dsimp; omega
            | tail _ hm => exact hszr x hm
          exact askBookThinner_cost_ge hthin (sortedAsks_with_head_size hs) hnn1 hsizes q hq htot
        · simp only [h2l, ↓reduceIte] at htot ⊢
          have hih := ih hsr hszr 0 (a2 - lvl.size) q (by omega) (by omega) hq htot
          rw [consumeAskPrefix_zero] at hih
          have hleRest := totalAskSize_consumeAskPrefix_le rest hszr (a2 - lvl.size) (by omega)
          exact Int.le_trans (walkAskCost_cons_le_tail lvl rest q hs hsizes hq (by omega)) hih
    · have h20 : ¬ a2 ≤ 0 := by omega
      simp only [h10, h20, ↓reduceIte] at htot ⊢
      by_cases h1l : a1 < lvl.size
      · simp only [h1l, ↓reduceIte]
        have hnn1 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a1 } :: rest), 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => dsimp; omega
          | tail _ hm => exact hszr x hm
        by_cases h2l : a2 < lvl.size
        · simp only [h2l, ↓reduceIte] at htot ⊢
          have hthin : AskBookThinner ({ price := lvl.price, size := lvl.size - a2 } :: rest)
              ({ price := lvl.price, size := lvl.size - a1 } :: rest) :=
            AskBookThinner.cons rfl (by dsimp; omega) (askBookThinner_refl rest)
          have hnn2 : ∀ x ∈ ({ price := lvl.price, size := lvl.size - a2 } :: rest), 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => dsimp; omega
            | tail _ hm => exact hszr x hm
          exact askBookThinner_cost_ge hthin (sortedAsks_with_head_size hs) hnn2 hnn1 q hq htot
        · simp only [h2l, ↓reduceIte] at htot ⊢
          have hih := ih hsr hszr 0 (a2 - lvl.size) q (by omega) (by omega) hq htot
          rw [consumeAskPrefix_zero] at hih
          have hleRest := totalAskSize_consumeAskPrefix_le rest hszr (a2 - lvl.size) (by omega)
          exact Int.le_trans
            (walkAskCost_cons_le_tail { price := lvl.price, size := lvl.size - a1 } rest q
              (sortedAsks_with_head_size hs) hnn1 hq (by omega)) hih
      · have h2l : ¬ a2 < lvl.size := by omega
        simp only [h1l, h2l, ↓reduceIte] at htot ⊢
        exact ih hsr hszr (a1 - lvl.size) (a2 - lvl.size) q (by omega) (by omega) hq htot

private theorem askBookThinner_consumeAskPrefix_cost_ge {b1 b2 : List ExitWidth.AskLevel}
    (ht : AskBookThinner b1 b2) (hs1 : ExitWidth.SortedAsks b1)
    (hsizes1 : ∀ l ∈ b1, 0 ≤ l.size) (hsizes2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ (a q : Int), 0 ≤ a → 0 ≤ q →
      q ≤ totalAskSize (consumeAskPrefix b1 a) →
      ExitWidth.walkAskCost (consumeAskPrefix b2 a) q ≤
        ExitWidth.walkAskCost (consumeAskPrefix b1 a) q := by
  induction ht with
  | nil =>
    intro a q _ hq htot
    simp only [consumeAskPrefix, totalAskSize] at htot ⊢
    have hqz : q = 0 := by omega
    subst hqz
    simp [ExitWidth.walkAskCost]
  | @cons l1 l2 r1 r2 hprice hsz hrest ih =>
    intro a q ha hq htot
    have hsr1 : ExitWidth.SortedAsks r1 := sortedAsks_tail hs1
    have hszr1 : ∀ x ∈ r1, 0 ≤ x.size := fun x hx => hsizes1 x (List.Mem.tail l1 hx)
    have hszr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hsizes2 x (List.Mem.tail l2 hx)
    by_cases ha0 : a ≤ 0
    · simp only [consumeAskPrefix, ha0, ↓reduceIte] at htot ⊢
      exact askBookThinner_cost_ge (AskBookThinner.cons hprice hsz hrest) hs1 hsizes1 hsizes2 q hq htot
    · simp only [consumeAskPrefix, ha0, ↓reduceIte] at htot ⊢
      by_cases ha1 : a < l1.size
      · have ha2 : a < l2.size := by omega
        simp only [ha1, ha2, ↓reduceIte] at htot ⊢
        have hthin : AskBookThinner ({ price := l1.price, size := l1.size - a } :: r1)
            ({ price := l2.price, size := l2.size - a } :: r2) :=
          AskBookThinner.cons hprice (by dsimp; omega) hrest
        have hnn1 : ∀ x ∈ ({ price := l1.price, size := l1.size - a } :: r1), 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => dsimp; omega
          | tail _ hm => exact hszr1 x hm
        have hnn2 : ∀ x ∈ ({ price := l2.price, size := l2.size - a } :: r2), 0 ≤ x.size := by
          intro x hx
          cases hx with
          | head => dsimp; omega
          | tail _ hm => exact hszr2 x hm
        exact askBookThinner_cost_ge hthin (sortedAsks_with_head_size hs1) hnn1 hnn2 q hq htot
      · simp only [ha1, ↓reduceIte] at htot ⊢
        by_cases ha2 : a < l2.size
        · simp only [ha2, ↓reduceIte]
          have hleR1 := totalAskSize_consumeAskPrefix_le r1 hszr1 (a - l1.size) (by omega)
          have hR1LeR2 : totalAskSize r1 ≤ totalAskSize r2 := askBookThinner_totalAskSize_le hrest
          have h1 := consumeAskPrefix_shift_cost_ge r1 hsr1 hszr1 0 (a - l1.size) q
            (by omega) (by omega) hq htot
          rw [consumeAskPrefix_zero] at h1
          have h2 := askBookThinner_cost_ge hrest hsr1 hszr1 hszr2 q hq (by omega)
          have hs2 : ExitWidth.SortedAsks (l2 :: r2) :=
            askBookThinner_sorted (AskBookThinner.cons hprice hsz hrest) hs1
          have hnn2 : ∀ x ∈ ({ price := l2.price, size := l2.size - a } :: r2), 0 ≤ x.size := by
            intro x hx
            cases hx with
            | head => dsimp; omega
            | tail _ hm => exact hszr2 x hm
          have h3 := walkAskCost_cons_le_tail { price := l2.price, size := l2.size - a } r2 q
            (sortedAsks_with_head_size hs2) hnn2 hq (by omega)
          exact Int.le_trans (Int.le_trans h3 h2) h1
        · simp only [ha2, ↓reduceIte]
          have hts1 := totalAskSize_consumeAskPrefix r1 hszr1 (a - l1.size) (by omega)
          have hts2 := totalAskSize_consumeAskPrefix r1 hszr1 (a - l2.size) (by omega)
          have htsLe : totalAskSize (consumeAskPrefix r1 (a - l1.size)) ≤
              totalAskSize (consumeAskPrefix r1 (a - l2.size)) := by
            rw [hts1, hts2]
            simp only [posPart]
            split <;> split <;> omega
          have h1 := consumeAskPrefix_shift_cost_ge r1 hsr1 hszr1 (a - l2.size) (a - l1.size) q
            (by omega) (by omega) hq htot
          have h2 := ih hsr1 hszr1 hszr2 (a - l2.size) q (by omega) hq (by omega)
          exact Int.le_trans h2 h1

private theorem scaleAskBookVec_sorted (dScale : Int) (ds : List Int) (book : List ExitWidth.AskLevel)
    (hs : ExitWidth.SortedAsks book) :
    ExitWidth.SortedAsks (scaleAskBookVec dScale ds book) := by
  induction ds generalizing book with
  | nil =>
    simp only [scaleAskBookVec]
    exact ExitWidth.SortedAsks.nil
  | cons d ds' ih =>
    cases book with
    | nil =>
      simp only [scaleAskBookVec]
      exact ExitWidth.SortedAsks.nil
    | cons l1 rest =>
      cases rest with
      | nil =>
        cases ds' <;> simp only [scaleAskBookVec] <;> exact ExitWidth.SortedAsks.single _
      | cons l2 tl =>
        cases ds' with
        | nil =>
          simp only [scaleAskBookVec]
          exact ExitWidth.SortedAsks.single _
        | cons d2 ds'' =>
          cases hs with
          | cons hle hs' =>
            simp only [scaleAskBookVec]
            exact ExitWidth.SortedAsks.cons hle (ih (l2 :: tl) hs')

private theorem scaleAskBookVec_thinner (dScale : Int) {dsMin dsTrue : List Int}
    (hret : RetentionDominates dsMin dsTrue) (hdScale : 0 < dScale) :
    ∀ (book : List ExitWidth.AskLevel), (∀ l ∈ book, 0 ≤ l.size) →
      AskBookThinner (scaleAskBookVec dScale dsMin book) (scaleAskBookVec dScale dsTrue book) := by
  induction hret with
  | nil =>
    intro book _
    simp only [scaleAskBookVec]
    exact AskBookThinner.nil
  | @cons a b xs ys _ hab _ ih =>
    intro book hsizes
    cases book with
    | nil =>
      simp only [scaleAskBookVec]
      exact AskBookThinner.nil
    | cons l rest =>
      simp only [scaleAskBookVec]
      have hl : 0 ≤ l.size := hsizes l (List.Mem.head rest)
      refine AskBookThinner.cons rfl ?_ (ih rest (fun x hx => hsizes x (List.Mem.tail l hx)))
      exact Int.ediv_le_ediv hdScale (mul_le_mul_of_nonneg_left_int hab hl)

private theorem scaleAskBookVec_nonneg (dScale : Int) (ds : List Int) (book : List ExitWidth.AskLevel)
    (hdScale : 0 < dScale) (hds : ∀ d ∈ ds, 0 ≤ d)
    (hp : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) :
    ∀ l ∈ scaleAskBookVec dScale ds book, 0 ≤ l.price ∧ 0 ≤ l.size := by
  induction ds generalizing book with
  | nil =>
    intro l hl
    simp only [scaleAskBookVec] at hl
    cases hl
  | cons d ds' ih =>
    cases book with
    | nil =>
      intro l hl
      simp only [scaleAskBookVec] at hl
      cases hl
    | cons x rest =>
      intro l hl
      simp only [scaleAskBookVec] at hl
      cases hl with
      | head =>
        have hx := hp x (List.Mem.head rest)
        have hd0 := hds d (List.Mem.head ds')
        exact ⟨hx.1, Int.ediv_nonneg (Int.mul_nonneg hx.2 hd0) (by omega)⟩
      | tail _ hm =>
        exact ih rest (fun y hy => hds y (List.Mem.tail d hy))
          (fun y hy => hp y (List.Mem.tail x hy)) l hm

-- =============================================================================
-- Public Theorems (8 Evo-CEGIS Guardrails & Physical Impossibility Walls)
-- =============================================================================

public section

theorem wash_sybil_ev_strictly_neg
    (pol : RebatePolicy) (usdcVol yesNoVol slipCost gasCost : Int)
    (hu : 0 ≤ usdcVol) (hyn : 0 ≤ yesNoVol) (hslip : 0 ≤ slipCost) (hgas : 0 ≤ gasCost)
    (hvol : 0 < usdcVol + yesNoVol)
    (hburn : 0 < pol.daoBurnBps)
    (hcap : pol.totalUsdcRebateBps + pol.daoBurnBps ≤ pol.usdcFeeBps)
    (hynReb : pol.yesNoRebateBps ≤ 0)
    (hynGas : 0 < yesNoVol → 0 < gasCost) :
    sybilWashPnl pol usdcVol yesNoVol slipCost gasCost < 0 := by
  simp only [sybilWashPnl]
  have hynTerm : yesNoVol * pol.yesNoRebateBps ≤ 0 := by
    have hnn : 0 ≤ yesNoVol * (-pol.yesNoRebateBps) := Int.mul_nonneg hyn (by omega)
    rw [Int.mul_neg] at hnn
    omega
  by_cases hupos : 0 < usdcVol
  · have huTerm : usdcVol * (pol.totalUsdcRebateBps - pol.usdcFeeBps) < 0 := by
      have hpos : 0 < usdcVol * (pol.usdcFeeBps - pol.totalUsdcRebateBps) :=
        Int.mul_pos hupos (by omega)
      have hneg : pol.totalUsdcRebateBps - pol.usdcFeeBps =
          -(pol.usdcFeeBps - pol.totalUsdcRebateBps) := by omega
      rw [hneg, Int.mul_neg]
      omega
    omega
  · have huZero : usdcVol = 0 := by omega
    have hynPos : 0 < yesNoVol := by omega
    have hgasPos : 0 < gasCost := hynGas hynPos
    rw [huZero, Int.zero_mul]
    omega

theorem jit_dwell_snapshot_zero_capture
    {n : Nat} (minDwell : Nat) (budget : Int)
    (passive : Fin n → LpEpochRecord)
    (jit : LpEpochRecord)
    (hbud : 0 ≤ budget)
    (hjit : jit.dwellSlots < minDwell ∨ jit.minSnapshotStake ≤ 0) :
    lpRebateShareNum minDwell budget jit = 0 ∧
    (∀ i, 0 ≤ lpRebateShareNum minDwell budget (passive i)) ∧
    sumFin n (fun i => eligibleStake minDwell (passive i)) +
      eligibleStake minDwell jit =
      sumFin n (fun i => eligibleStake minDwell (passive i)) := by
  have hjitZero : eligibleStake minDwell jit = 0 := by
    simp only [eligibleStake, posPart]
    rcases hjit with hdwell | hstake
    · split
      · omega
      · rfl
    · split
      · split <;> omega
      · rfl
  refine ⟨?_, ?_, ?_⟩
  · simp [lpRebateShareNum, hjitZero]
  · intro i
    simp only [lpRebateShareNum]
    have hst : 0 ≤ eligibleStake minDwell (passive i) := by
      simp only [eligibleStake, posPart]
      split
      · split <;> omega
      · exact Int.le_refl 0
    exact Int.mul_nonneg hbud hst
  · rw [hjitZero, Int.add_zero]

theorem funding_adjusted_strike_eliminates_death_zone
    (q S0 C0 m D F FMax SMark SIdx bAdv K1 : Int)
    (hq : 0 < q) (hD : 0 < D) (hm : m < D)
    (hF : F ≤ FMax)
    (hbasis : SIdx - SMark ≤ bAdv)
    (hliq : D * (C0 - F + q * (SMark - S0)) ≤ m * q * SMark)
    (hstrike : D * (q * S0 - C0 + FMax) + q * (D - m) * bAdv ≤ q * (D - m) * K1) :
    RangeWeld.noPayoff K1 SIdx = 1 := by
  have hqdm : 0 < q * (D - m) := Int.mul_pos hq (by omega)
  have hliqRearr : q * (D - m) * SMark ≤ D * (q * S0 - C0 + F) := by
    have hexp :
        q * (D - m) * SMark - D * (q * S0 - C0 + F) =
          D * (C0 - F + q * (SMark - S0)) - m * q * SMark := by
      rw [Int.mul_sub q D m, Int.sub_mul (q * D) (q * m) SMark,
          Int.mul_comm q D, Int.mul_comm q m,
          Int.mul_add D (q * S0 - C0) F, Int.mul_sub D (q * S0) C0,
          Int.mul_add D (C0 - F) (q * (SMark - S0)), Int.mul_sub D C0 F,
          Int.mul_sub q SMark S0, Int.mul_sub D (q * SMark) (q * S0),
          ← Int.mul_assoc D q SMark, ← Int.mul_assoc D q S0]
      omega
    omega
  have hfundStep : D * (q * S0 - C0 + F) ≤ D * (q * S0 - C0 + FMax) :=
    mul_le_mul_of_nonneg_left_int (by omega) (by omega)
  have hbasisStep : q * (D - m) * (SIdx - SMark) ≤ q * (D - m) * bAdv :=
    mul_le_mul_of_nonneg_left_int hbasis (by omega)
  rw [Int.mul_sub] at hbasisStep
  have hprodLe : q * (D - m) * SIdx ≤ q * (D - m) * K1 := by omega
  have hle : SIdx ≤ K1 := le_of_mul_le_mul_left_pos hqdm hprodLe
  simp [RangeWeld.noPayoff, hle]

theorem spoof_and_crowd_exit_width_dominance
    (book : List ExitWidth.BidLevel) (dsMin dsTrue : List Int)
    (collateral markPrice entryPrice posSize qStar B aheadTrue aheadMax dScale : Int)
    (hsort : ExitWidth.SortedBids book)
    (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale)
    (hret : RetentionDominates dsMin dsTrue)
    (haTrue : 0 ≤ aheadTrue) (haLe : aheadTrue ≤ aheadMax) (hq : 0 ≤ qStar)
    (hfull : ExitWidth.walkFilled
        (consumePrefix (scaleBookVec dScale dsMin book) aheadMax) qStar = qStar)
    (hhead : B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
        (consumePrefix (scaleBookVec dScale dsMin book) aheadMax)) :
    ExitWidth.walkFilled
        (consumePrefix (scaleBookVec dScale dsTrue book) aheadTrue) qStar = qStar ∧
    B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
        (consumePrefix (scaleBookVec dScale dsTrue book) aheadTrue) := by
  let bMin := scaleBookVec dScale dsMin book
  let bTrue := scaleBookVec dScale dsTrue book
  have ⟨hdsMin, hdsTrue⟩ := retention_nonneg hret
  have hsMin : ExitWidth.SortedBids bMin := scaleBookVec_sorted dScale dsMin book hsort
  have hnnMin : ∀ l ∈ bMin, 0 ≤ l.price ∧ 0 ≤ l.size :=
    scaleBookVec_nonneg dScale dsMin book hdScale hdsMin hbook
  have hnnTrue : ∀ l ∈ bTrue, 0 ≤ l.price ∧ 0 ≤ l.size :=
    scaleBookVec_nonneg dScale dsTrue book hdScale hdsTrue hbook
  have hthin : BookThinner bMin bTrue :=
    scaleBookVec_thinner dScale hret hdScale book (fun l hl => (hbook l hl).2)
  have hproc1 : ExitWidth.walkProceeds (consumePrefix bMin aheadMax) qStar ≤
      ExitWidth.walkProceeds (consumePrefix bMin aheadTrue) qStar :=
    consumePrefix_shift_proceeds_le bMin hsMin hnnMin aheadTrue aheadMax qStar haTrue haLe hq
  have hproc2 : ExitWidth.walkProceeds (consumePrefix bMin aheadTrue) qStar ≤
      ExitWidth.walkProceeds (consumePrefix bTrue aheadTrue) qStar :=
    bookThinner_consumePrefix_proceeds_le hthin hsMin hnnMin hnnTrue aheadTrue qStar haTrue hq
  have hfillMin := walkFilled_eq_min_totalSize (consumePrefix bMin aheadMax)
    (consumePrefix_sizes_nonneg bMin (fun l hl => (hnnMin l hl).2) aheadMax (by omega)) qStar hq
  have hfillTrue := walkFilled_eq_min_totalSize (consumePrefix bTrue aheadTrue)
    (consumePrefix_sizes_nonneg bTrue (fun l hl => (hnnTrue l hl).2) aheadTrue haTrue) qStar hq
  have htsMin := totalSize_consumePrefix bMin (fun l hl => (hnnMin l hl).2) aheadMax (by omega)
  have htsTrue := totalSize_consumePrefix bTrue (fun l hl => (hnnTrue l hl).2) aheadTrue haTrue
  have htsLe : totalSize bMin ≤ totalSize bTrue := bookThinner_totalSize_le hthin
  have htsDom : totalSize (consumePrefix bMin aheadMax) ≤
      totalSize (consumePrefix bTrue aheadTrue) := by
    rw [htsMin, htsTrue]
    simp only [posPart]
    split <;> split <;> omega
  refine ⟨?_, ?_⟩
  · change ExitWidth.walkFilled (consumePrefix bTrue aheadTrue) qStar = qStar
    change ExitWidth.walkFilled (consumePrefix bMin aheadMax) qStar = qStar at hfull
    rw [hfillTrue]
    rw [hfillMin] at hfull
    split at hfull <;> split <;> omega
  · change B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
      (consumePrefix bTrue aheadTrue)
    change B ≤ ExitWidth.postReductionEquity collateral markPrice entryPrice posSize qStar
      (consumePrefix bMin aheadMax) at hhead
    simp only [ExitWidth.postReductionEquity] at hhead ⊢
    omega

theorem usdc_sandwich_negative_ev
    (qS pIn pOut feeBps sTolBps D : Int)
    (hqS : 0 < qS) (hpIn : 0 < pIn) (hD : 0 < D) (hfee : feeBps < D)
    (hslip : pOut * D ≤ pIn * (D + sTolBps))
    (hbarrier : sTolBps * (D - feeBps) < 2 * feeBps * D) :
    sandwichNetScaled qS pIn pOut feeBps D < 0 := by
  have h1 : (pOut * D) * (D - feeBps) ≤ (pIn * (D + sTolBps)) * (D - feeBps) :=
    mul_le_mul_of_nonneg_right_int hslip (by omega)
  have hid :
      (D + sTolBps) * (D - feeBps) - (D + feeBps) * D =
        sTolBps * (D - feeBps) - 2 * feeBps * D := by
    rw [Int.add_mul D sTolBps (D - feeBps), Int.mul_sub D D feeBps,
        Int.add_mul D feeBps D, Int.mul_comm D feeBps, Int.mul_assoc 2 feeBps D]
    omega
  have hfactor : (D + sTolBps) * (D - feeBps) < (D + feeBps) * D := by omega
  have h2 : pIn * ((D + sTolBps) * (D - feeBps)) < pIn * ((D + feeBps) * D) := by
    have hpos : 0 < pIn * ((D + feeBps) * D - (D + sTolBps) * (D - feeBps)) :=
      Int.mul_pos hpIn (by omega)
    rw [Int.mul_sub] at hpos
    omega
  have hlhsEq : D * (pOut * (D - feeBps)) = (pOut * D) * (D - feeBps) := by
    rw [← Int.mul_assoc D pOut (D - feeBps), Int.mul_comm D pOut]
  have hmidEq : (pIn * (D + sTolBps)) * (D - feeBps) = pIn * ((D + sTolBps) * (D - feeBps)) :=
    Int.mul_assoc pIn (D + sTolBps) (D - feeBps)
  have hrhsEq : D * (pIn * (D + feeBps)) = pIn * ((D + feeBps) * D) := by
    rw [← Int.mul_assoc pIn (D + feeBps) D, Int.mul_comm (pIn * (D + feeBps)) D]
  have hDlt : D * (pOut * (D - feeBps)) < D * (pIn * (D + feeBps)) := by
    rw [hlhsEq, hrhsEq]
    rw [hmidEq] at h1
    omega
  have hleg : pOut * (D - feeBps) < pIn * (D + feeBps) :=
    lt_of_mul_lt_mul_left_pos hD hDlt
  simp only [sandwichNetScaled]
  have hpos : 0 < qS * (pIn * (D + feeBps) - pOut * (D - feeBps)) := Int.mul_pos hqS (by omega)
  have hneg : pOut * (D - feeBps) - pIn * (D + feeBps) =
      -(pIn * (D + feeBps) - pOut * (D - feeBps)) := by omega
  rw [hneg, Int.mul_neg]
  omega

theorem trimmed_istl_byzantine_close_sound
    (K : Int) (f : Nat) (xs ys : List ProofOfClose.OracleSample)
    (hquorum : 2 * f < xs.length)
    (hw : ProofOfClose.SamplesWidened xs ys)
    (hconf : ∀ s ∈ xs, 0 ≤ s.conf) :
    (xs.length - f ≤ countCertYes K xs →
      robustCloseVerdict K f xs = .yes ∧
      robustCloseVerdict K f ys ≠ .no) ∧
    (robustCloseVerdict K f xs = .no →
      robustCloseVerdict K f ys ≠ .yes) := by
  have hlen : xs.length = ys.length := samplesWidened_length hw
  have hyesMono : countCertYes K ys ≤ countCertYes K xs := countCertYes_widened_le K hw
  have hnoMono : countCertNo K ys ≤ countCertNo K xs := countCertNo_widened_le K hw
  have hdisj : countCertYes K xs + countCertNo K xs ≤ xs.length :=
    countCert_disjoint_le_length K xs hconf
  refine ⟨?_, ?_⟩
  · intro hyesX
    refine ⟨?_, ?_⟩
    · simp only [robustCloseVerdict]
      have hnotLe : ¬ xs.length ≤ 2 * f := by omega
      simp only [hnotLe, hyesX, ↓reduceIte]
    · intro hysNo
      simp only [robustCloseVerdict] at hysNo
      split at hysNo
      · exact ProofOfClose.CloseVerdict.noConfusion hysNo
      · split at hysNo
        · exact ProofOfClose.CloseVerdict.noConfusion hysNo
        · split at hysNo
          · rename_i hnoY
            omega
          · exact ProofOfClose.CloseVerdict.noConfusion hysNo
  · intro hxsNo hysYes
    simp only [robustCloseVerdict] at hxsNo hysYes
    split at hxsNo
    · exact ProofOfClose.CloseVerdict.noConfusion hxsNo
    · split at hxsNo
      · exact ProofOfClose.CloseVerdict.noConfusion hxsNo
      · split at hxsNo
        · rename_i hnotYesX _
          split at hysYes
          · exact ProofOfClose.CloseVerdict.noConfusion hysYes
          · split at hysYes
            · rename_i hyesY
              omega
            · split at hysYes <;> exact ProofOfClose.CloseVerdict.noConfusion hysYes
        · exact ProofOfClose.CloseVerdict.noConfusion hxsNo

theorem impossibility_wick_rebound_static_european_double_loss
    (q S0 C0 m D K1 N prem : Int)
    (hS0 : 0 < S0) (hprem : 0 < prem)
    (hliq1 : q * (D - m) ≤ D * (q * S0 - C0)) :
    ∃ (sWick sTerm : Int),
      0 < sWick ∧ 0 < sTerm ∧
      D * (C0 + q * (sWick - S0)) ≤ m * q * sWick ∧
      RangeWeld.noPayoff K1 sTerm = 0 ∧
      C0 < C0 + prem - N * RangeWeld.noPayoff K1 sTerm := by
  let sTerm := if K1 < S0 then S0 else K1 + 1
  have hsTermPos : 0 < sTerm := by
    dsimp only [sTerm]
    split <;> omega
  have hnoZero : RangeWeld.noPayoff K1 sTerm = 0 := by
    dsimp only [sTerm, RangeWeld.noPayoff]
    split <;> split <;> omega
  have hliqWick : D * (C0 + q * (1 - S0)) ≤ m * q * 1 := by
    rw [Int.mul_sub q D m, Int.mul_sub D (q * S0) C0, Int.mul_comm q D, Int.mul_comm q m] at hliq1
    rw [Int.mul_add D C0 (q * (1 - S0)), Int.mul_sub q 1 S0, Int.mul_one q,
        Int.mul_sub D q (q * S0), Int.mul_one (m * q)]
    omega
  refine ⟨1, sTerm, by omega, hsTermPos, hliqWick, hnoZero, ?_⟩
  rw [hnoZero, Int.mul_zero]
  omega

theorem impossibility_adl_solvency_fairness_wall
    {n : Nat} (cap h : Fin n → Int) (deficit reserve : Int)
    (hcap : ∀ i, h i ≤ cap i) :
    (sumFin n cap + reserve < deficit →
      0 < deficit - (sumFin n h + reserve)) ∧
    (0 < deficit → reserve ≤ 0 → deficit ≤ sumFin n h + reserve →
      ∃ i : Fin n, 0 < h i) := by
  refine ⟨?_, ?_⟩
  · intro hinsolv
    have hsumLe : sumFin n h ≤ sumFin n cap := sumFin_le_sumFin h cap hcap
    omega
  · intro hdef hres hsolv
    exact exists_pos_of_sumFin_pos h (by omega)

theorem spoof_and_crowd_short_exit_width_dominance
    (book : List ExitWidth.AskLevel) (dsMin dsTrue : List Int)
    (collateral markPrice entryPrice posSize qStar B aheadTrue aheadMax dScale : Int)
    (hsort : ExitWidth.SortedAsks book)
    (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale)
    (hret : RetentionDominates dsMin dsTrue)
    (haTrue : 0 ≤ aheadTrue) (haLe : aheadTrue ≤ aheadMax) (hq : 0 ≤ qStar)
    (hfull : ExitWidth.walkAskFilled
        (consumeAskPrefix (scaleAskBookVec dScale dsMin book) aheadMax) qStar = qStar)
    (hhead : B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
        (consumeAskPrefix (scaleAskBookVec dScale dsMin book) aheadMax)) :
    ExitWidth.walkAskFilled
        (consumeAskPrefix (scaleAskBookVec dScale dsTrue book) aheadTrue) qStar = qStar ∧
    B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
        (consumeAskPrefix (scaleAskBookVec dScale dsTrue book) aheadTrue) := by
  let bMin := scaleAskBookVec dScale dsMin book
  let bTrue := scaleAskBookVec dScale dsTrue book
  have ⟨hdsMin, hdsTrue⟩ := retention_nonneg hret
  have hsMin : ExitWidth.SortedAsks bMin := scaleAskBookVec_sorted dScale dsMin book hsort
  have hnnMin : ∀ l ∈ bMin, 0 ≤ l.price ∧ 0 ≤ l.size :=
    scaleAskBookVec_nonneg dScale dsMin book hdScale hdsMin hbook
  have hnnTrue : ∀ l ∈ bTrue, 0 ≤ l.price ∧ 0 ≤ l.size :=
    scaleAskBookVec_nonneg dScale dsTrue book hdScale hdsTrue hbook
  have hthin : AskBookThinner bMin bTrue :=
    scaleAskBookVec_thinner dScale hret hdScale book (fun l hl => (hbook l hl).2)
  have hfillMin := walkAskFilled_eq_min_totalAskSize (consumeAskPrefix bMin aheadMax)
    (consumeAskPrefix_sizes_nonneg bMin (fun l hl => (hnnMin l hl).2) aheadMax (by omega)) qStar hq
  have hfillTrue := walkAskFilled_eq_min_totalAskSize (consumeAskPrefix bTrue aheadTrue)
    (consumeAskPrefix_sizes_nonneg bTrue (fun l hl => (hnnTrue l hl).2) aheadTrue haTrue) qStar hq
  have htsMin := totalAskSize_consumeAskPrefix bMin (fun l hl => (hnnMin l hl).2) aheadMax (by omega)
  have htsMid := totalAskSize_consumeAskPrefix bMin (fun l hl => (hnnMin l hl).2) aheadTrue haTrue
  have htsTrue := totalAskSize_consumeAskPrefix bTrue (fun l hl => (hnnTrue l hl).2) aheadTrue haTrue
  have htsLe : totalAskSize bMin ≤ totalAskSize bTrue := askBookThinner_totalAskSize_le hthin
  have hqLeWorst : qStar ≤ totalAskSize (consumeAskPrefix bMin aheadMax) := by
    change ExitWidth.walkAskFilled (consumeAskPrefix bMin aheadMax) qStar = qStar at hfull
    rw [hfillMin] at hfull
    split at hfull <;> omega
  have htsMinLeMid : totalAskSize (consumeAskPrefix bMin aheadMax) ≤
      totalAskSize (consumeAskPrefix bMin aheadTrue) := by
    rw [htsMin, htsMid]
    simp only [posPart]
    split <;> split <;> omega
  have htsMidLeTrue : totalAskSize (consumeAskPrefix bMin aheadTrue) ≤
      totalAskSize (consumeAskPrefix bTrue aheadTrue) := by
    rw [htsMid, htsTrue]
    simp only [posPart]
    split <;> split <;> omega
  have hcost1 : ExitWidth.walkAskCost (consumeAskPrefix bMin aheadTrue) qStar ≤
      ExitWidth.walkAskCost (consumeAskPrefix bMin aheadMax) qStar :=
    consumeAskPrefix_shift_cost_ge bMin hsMin (fun l hl => (hnnMin l hl).2)
      aheadTrue aheadMax qStar haTrue haLe hq hqLeWorst
  have hcost2 : ExitWidth.walkAskCost (consumeAskPrefix bTrue aheadTrue) qStar ≤
      ExitWidth.walkAskCost (consumeAskPrefix bMin aheadTrue) qStar :=
    askBookThinner_consumeAskPrefix_cost_ge hthin hsMin
      (fun l hl => (hnnMin l hl).2) (fun l hl => (hnnTrue l hl).2)
      aheadTrue qStar haTrue hq (by omega)
  refine ⟨?_, ?_⟩
  · change ExitWidth.walkAskFilled (consumeAskPrefix bTrue aheadTrue) qStar = qStar
    rw [hfillTrue]
    split <;> omega
  · change B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
      (consumeAskPrefix bTrue aheadTrue)
    change B ≤ ExitWidth.postReductionShortEquity collateral markPrice entryPrice posSize qStar
      (consumeAskPrefix bMin aheadMax) at hhead
    simp only [ExitWidth.postReductionShortEquity] at hhead ⊢
    omega

theorem short_funding_adjusted_ceiling_eliminates_death_zone
    (q S0 C0 m D F FMax SMark SIdx bAdv K1 : Int)
    (hq : 0 < q) (hD : 0 < D) (hm : 0 ≤ m)
    (hF : F ≤ FMax)
    (hbasis : SMark - SIdx ≤ bAdv)
    (hliq : D * (C0 - F + q * (S0 - SMark)) ≤ m * q * SMark)
    (hceiling : q * (D + m) * K1 + q * (D + m) * bAdv < D * (q * S0 + C0 - FMax)) :
    RangeWeld.yesPayoff K1 SIdx = 1 := by
  have hqdm : 0 < q * (D + m) := Int.mul_pos hq (by omega)
  have hliqRearr : D * (q * S0 + C0 - F) ≤ q * (D + m) * SMark := by
    have hexp :
        D * (q * S0 + C0 - F) - q * (D + m) * SMark =
          D * (C0 - F + q * (S0 - SMark)) - m * q * SMark := by
      rw [Int.mul_add q D m, Int.add_mul (q * D) (q * m) SMark,
          Int.mul_comm q D, Int.mul_comm q m,
          Int.mul_sub D (q * S0 + C0) F, Int.mul_add D (q * S0) C0,
          Int.mul_add D (C0 - F) (q * (S0 - SMark)), Int.mul_sub D C0 F,
          Int.mul_sub q S0 SMark, Int.mul_sub D (q * S0) (q * SMark),
          ← Int.mul_assoc D q SMark, ← Int.mul_assoc D q S0]
      omega
    omega
  have hfundStep : D * (q * S0 + C0 - FMax) ≤ D * (q * S0 + C0 - F) :=
    mul_le_mul_of_nonneg_left_int (by omega) (by omega)
  have hbasisStep : q * (D + m) * (SMark - SIdx) ≤ q * (D + m) * bAdv :=
    mul_le_mul_of_nonneg_left_int hbasis (by omega)
  rw [Int.mul_sub] at hbasisStep
  have hprodLt : q * (D + m) * K1 < q * (D + m) * SIdx := by omega
  have hlt : K1 < SIdx := lt_of_mul_lt_mul_left_pos hqdm hprodLt
  simp [RangeWeld.yesPayoff, hlt]

theorem impossibility_short_upside_wick_static_european_double_loss
    (q S0 C0 m D K1 N prem : Int)
    (hq : 0 < q) (hS0 : 0 < S0) (hK1 : 0 < K1) (hprem : 0 < prem) (hD : 0 < D) (hm : 0 ≤ m) :
    ∃ (sWick sTerm : Int),
      0 < sWick ∧ 0 < sTerm ∧
      D * (C0 + q * (S0 - sWick)) ≤ m * q * sWick ∧
      RangeWeld.yesPayoff K1 sTerm = 0 ∧
      C0 < C0 + prem - N * RangeWeld.yesPayoff K1 sTerm := by
  let sWick := S0 + posPart (D * (q * S0 + C0))
  let sTerm := if S0 ≤ K1 then S0 else K1
  have hposPartNn : 0 ≤ posPart (D * (q * S0 + C0)) := by
    simp only [posPart]; split <;> omega
  have hposPartGe : D * (q * S0 + C0) ≤ posPart (D * (q * S0 + C0)) := by
    simp only [posPart]; split <;> omega
  have hsWickPos : 0 < sWick := by dsimp only [sWick]; omega
  have hsTermPos : 0 < sTerm := by dsimp only [sTerm]; split <;> omega
  have hyesZero : RangeWeld.yesPayoff K1 sTerm = 0 := by
    dsimp only [sTerm, RangeWeld.yesPayoff]
    split <;> split <;> omega
  have hqdm : 1 ≤ q * (D + m) := by
    have hpos : 0 < q * (D + m) := Int.mul_pos hq (by omega)
    omega
  have hmulGe : sWick ≤ q * (D + m) * sWick := by
    have h1 := mul_le_mul_of_nonneg_right_int hqdm (by omega : 0 ≤ sWick)
    rw [Int.one_mul] at h1
    exact h1
  have hbound : D * (q * S0 + C0) ≤ q * (D + m) * sWick := by
    dsimp only [sWick] at hmulGe ⊢
    omega
  have hliqWick : D * (C0 + q * (S0 - sWick)) ≤ m * q * sWick := by
    have hexp :
        D * (q * S0 + C0) - q * (D + m) * sWick =
          D * (C0 + q * (S0 - sWick)) - m * q * sWick := by
      rw [Int.mul_add q D m, Int.add_mul (q * D) (q * m) sWick,
          Int.mul_comm q D, Int.mul_comm q m,
          Int.mul_add D (q * S0) C0,
          Int.mul_add D C0 (q * (S0 - sWick)),
          Int.mul_sub q S0 sWick, Int.mul_sub D (q * S0) (q * sWick),
          ← Int.mul_assoc D q sWick, ← Int.mul_assoc D q S0]
      omega
    omega
  refine ⟨sWick, sTerm, hsWickPos, hsTermPos, hliqWick, hyesZero, ?_⟩
  rw [hyesZero, Int.mul_zero]
  omega

end

end GalahadCore.EvoGuardrails
