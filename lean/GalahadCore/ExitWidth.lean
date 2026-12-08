module

public import GalahadSpec

/-!
# Exit Width Monotone Orderbook Execution & Headroom (`GalahadCore.ExitWidth`)

Proves:
1. `sorted_bid_walk_nondecreasing_slippage`: walking L2 bid levels produces
   non-decreasing cumulative slippage as sell size `q` grows.
2. `depth_retention_proceeds_monotone`: under higher depth retention `d1 ≤ d2`,
   both realized proceeds and filled quantity are monotonically non-decreasing.
3. `worst_depth_headroom_dominates`: if reduction `qStar` fills and maintains
   equity headroom `≥ B` at worst depth retention `dMin`, it fills and maintains
   headroom `≥ B` across every less-severe depth retention `d ≥ dMin`.
4. `sorted_ask_walk_nondecreasing_slippage`: walking L2 ask levels produces
   non-decreasing cumulative buyback slippage as short-cover size `q` grows.
5. `ask_depth_retention_cost_monotone`: under higher ask-depth retention `d1 ≤ d2`,
   filled quantity is monotonically non-decreasing and, whenever `d1` fills `q`,
   buyback cost is monotonically non-increasing.
6. `worst_ask_depth_headroom_dominates`: if short reduction `qStar` fills and
   maintains short equity headroom `≥ B` at worst ask retention `dMin`, it fills
   and maintains headroom `≥ B` across every higher retention `d ≥ dMin`.
-/

namespace GalahadCore.ExitWidth

private inductive BookThinner : List BidLevel → List BidLevel → Prop
  | nil : BookThinner [] []
  | cons {l1 l2 : BidLevel} {r1 r2 : List BidLevel} :
      l1.price = l2.price → l1.size ≤ l2.size →
      BookThinner r1 r2 → BookThinner (l1 :: r1) (l2 :: r2)

private theorem sortedBids_head_ge_all {l : BidLevel} {rest : List BidLevel}
    (hs : SortedBids (l :: rest)) : ∀ x ∈ rest, x.price ≤ l.price := by
  induction rest generalizing l with
  | nil => intro x hx; cases hx
  | cons l2 tl ih =>
    cases hs with
    | cons hle hrest =>
      intro x hx
      cases hx with
      | head => exact hle
      | tail _ hmem => exact Int.le_trans (ih hrest x hmem) hle

private theorem sortedBids_tail {l : BidLevel} {rest : List BidLevel}
    (hs : SortedBids (l :: rest)) : SortedBids rest := by
  cases hs with
  | single => exact SortedBids.nil
  | cons _ hrest => exact hrest

private theorem mul_le_mul_of_nonneg_left_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    c * a ≤ c * b := by
  have hdiff : 0 ≤ b - a := by omega
  have hprod : 0 ≤ c * (b - a) := Int.mul_nonneg hc hdiff
  rw [Int.mul_sub] at hprod
  omega

private theorem mul_le_mul_of_nonneg_right_int {a b c : Int} (h : a ≤ b) (hc : 0 ≤ c) :
    a * c ≤ b * c := by
  have hdiff : 0 ≤ b - a := by omega
  have hprod : 0 ≤ (b - a) * c := Int.mul_nonneg hdiff hc
  rw [Int.sub_mul] at hprod
  omega

private theorem walkProceeds_zero (book : List BidLevel) : walkProceeds book 0 = 0 := by
  cases book <;> simp [walkProceeds]

private theorem walkFilled_zero (book : List BidLevel) : walkFilled book 0 = 0 := by
  cases book <;> simp [walkFilled]

private theorem walkFilled_le_q (book : List BidLevel) (q : Int) (hq : 0 ≤ q)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    walkFilled book q ≤ q := by
  induction book generalizing q with
  | nil => simp [walkFilled, hq]
  | cons lvl rest ih =>
    simp only [walkFilled]
    split
    · omega
    · have hl : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
      have hrest : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
      split
      · rw [Int.sub_self, walkFilled_zero]; omega
      · have ih1 := ih (q - lvl.size) (by omega) hrest
        omega

private theorem walkProceeds_marginal_cap (book : List BidLevel) (pCap a d : Int)
    (hpCap : 0 ≤ pCap)
    (hp : ∀ l ∈ book, l.price ≤ pCap) (hsizes : ∀ l ∈ book, 0 ≤ l.size)
    (ha : 0 ≤ a) (hd : 0 ≤ d) :
    walkProceeds book (a + d) ≤ walkProceeds book a + d * pCap := by
  induction book generalizing a d with
  | nil =>
    simp only [walkProceeds]
    have hmul : 0 ≤ d * pCap := Int.mul_nonneg hd hpCap
    omega
  | cons lvl rest ih =>
    have hlp : lvl.price ≤ pCap := hp lvl (List.Mem.head rest)
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hpr : ∀ l ∈ rest, l.price ≤ pCap := fun l hm => hp l (List.Mem.tail lvl hm)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    by_cases had0 : a + d ≤ 0
    · have hd0 : d = 0 := by omega
      have ha0 : a = 0 := by omega
      subst ha0; subst hd0
      simp [walkProceeds_zero]
    · by_cases ha0 : a ≤ 0
      · have haz : a = 0 := by omega
        subst haz
        have hdn0 : ¬ d ≤ 0 := by omega
        simp only [Int.zero_add, walkProceeds_zero]
        simp only [walkProceeds, hdn0, ↓reduceIte]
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
      · simp only [walkProceeds, had0, ha0, ↓reduceIte]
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

private theorem walkFilled_marginal_cap (book : List BidLevel) (a d : Int)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) (ha : 0 ≤ a) (hd : 0 ≤ d) :
    walkFilled book (a + d) ≤ walkFilled book a + d := by
  induction book generalizing a d with
  | nil => simp [walkFilled]; omega
  | cons lvl rest ih =>
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    by_cases had0 : a + d ≤ 0
    · have hd0 : d = 0 := by omega
      have ha0 : a = 0 := by omega
      subst ha0; subst hd0
      simp [walkFilled_zero]
    · by_cases ha0 : a ≤ 0
      · have haz : a = 0 := by omega
        subst haz
        have hdn0 : ¬ d ≤ 0 := by omega
        simp only [Int.zero_add, walkFilled_zero]
        simp only [walkFilled, hdn0, ↓reduceIte]
        by_cases hdl : d ≤ lvl.size
        · simp only [hdl, ↓reduceIte, Int.sub_self, walkFilled_zero]; omega
        · simp only [hdl, ↓reduceIte]
          have hih := ih 0 (d - lvl.size) hsr (by omega) (by omega)
          rw [Int.zero_add, walkFilled_zero, Int.zero_add] at hih
          omega
      · simp only [walkFilled, had0, ha0, ↓reduceIte]
        by_cases hadl : a + d ≤ lvl.size
        · have hal : a ≤ lvl.size := by omega
          simp only [hadl, hal, ↓reduceIte, Int.sub_self, walkFilled_zero]; omega
        · simp only [hadl, ↓reduceIte]
          by_cases hal : a ≤ lvl.size
          · simp only [hal, ↓reduceIte, Int.sub_self, walkFilled_zero]
            have hih := ih 0 (a + d - lvl.size) hsr (by omega) (by omega)
            rw [Int.zero_add, walkFilled_zero, Int.zero_add] at hih
            omega
          · simp only [hal, ↓reduceIte]
            have hih := ih (a - lvl.size) d hsr (by omega) hd
            have heq : a + d - lvl.size = (a - lvl.size) + d := by omega
            rw [heq]
            omega

private theorem bookThinner_proceeds_le {b1 b2 : List BidLevel}
    (ht : BookThinner b1 b2) (hs : SortedBids b1)
    (hp : ∀ l ∈ b1, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → walkProceeds b1 q ≤ walkProceeds b2 q := by
  induction ht with
  | nil => intro q _; simp [walkProceeds]
  | @cons l1 l2 r1 r2 hprice hsz _ ih =>
    intro q hq
    have hsortedTail : SortedBids r1 := sortedBids_tail hs
    have hcapTail : ∀ x ∈ r1, x.price ≤ l1.price := sortedBids_head_ge_all hs
    have hp1 : 0 ≤ l1.price := (hp l1 (List.Mem.head r1)).1
    have hpr1 : ∀ x ∈ r1, 0 ≤ x.price ∧ 0 ≤ x.size := fun x hx => hp x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    simp only [walkProceeds]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by
        dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by
        dsimp only [take2]; split <;> omega
      have hdeltaNonneg : 0 ≤ take2 - take1 := by omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hcap := walkProceeds_marginal_cap r1 l1.price (q - take2) (take2 - take1)
        hp1 hcapTail (fun x hx => (hpr1 x hx).2) hq2Nonneg hdeltaNonneg
      have hih := ih hsortedTail hpr1 hsr2 (q - take2) hq2Nonneg
      have hlin : take1 * l1.price + (take2 - take1) * l1.price = take2 * l2.price := by
        rw [← Int.add_mul, hprice]
        congr 1
        omega
      change take1 * l1.price + walkProceeds r1 (q - take1) ≤
        take2 * l2.price + walkProceeds r2 (q - take2)
      rw [hdecomp]
      omega

private theorem bookThinner_filled_le {b1 b2 : List BidLevel}
    (ht : BookThinner b1 b2) (hs1 : ∀ l ∈ b1, 0 ≤ l.size) (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → walkFilled b1 q ≤ walkFilled b2 q := by
  induction ht with
  | nil => intro q _; simp [walkFilled]
  | @cons l1 l2 r1 r2 _ hsz _ ih =>
    intro q hq
    have hsr1 : ∀ x ∈ r1, 0 ≤ x.size := fun x hx => hs1 x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    simp only [walkFilled]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by
        dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by
        dsimp only [take2]; split <;> omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hcap := walkFilled_marginal_cap r1 (q - take2) (take2 - take1) hsr1 hq2Nonneg (by omega)
      have hih := ih hsr1 hsr2 (q - take2) hq2Nonneg
      change take1 + walkFilled r1 (q - take1) ≤ take2 + walkFilled r2 (q - take2)
      rw [hdecomp]
      omega

private theorem scaleBook_sorted {book : List BidLevel} {d dScale : Int}
    (hs : SortedBids book) : SortedBids (scaleBook d dScale book) := by
  induction hs with
  | nil => exact SortedBids.nil
  | single l => exact SortedBids.single _
  | cons hle _ ih => exact SortedBids.cons hle ih

private theorem scaleBook_thinner {book : List BidLevel} {d1 d2 dScale : Int}
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) (hdScale : 0 < dScale) (hd : d1 ≤ d2) :
    BookThinner (scaleBook d1 dScale book) (scaleBook d2 dScale book) := by
  induction book with
  | nil => exact BookThinner.nil
  | cons l rest ih =>
    simp only [scaleBook, List.map_cons]
    refine BookThinner.cons rfl ?_ ?_
    · have hl : 0 ≤ l.size := hsizes l (List.Mem.head rest)
      exact Int.ediv_le_ediv hdScale (mul_le_mul_of_nonneg_left_int hd hl)
    · exact ih (fun x hx => hsizes x (List.Mem.tail l hx))

private theorem scaleBook_nonneg {book : List BidLevel} (d dScale : Int)
    (hp : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) (hdScale : 0 < dScale) (hd : 0 ≤ d) :
    ∀ l ∈ scaleBook d dScale book, 0 ≤ l.price ∧ 0 ≤ l.size := by
  induction book with
  | nil => intro l hl; cases hl
  | cons x rest ih =>
    intro l hl
    cases hl with
    | head =>
      have hx := hp x (List.Mem.head rest)
      refine ⟨hx.1, Int.ediv_nonneg (Int.mul_nonneg hx.2 hd) (by omega)⟩
    | tail _ hmem =>
      exact ih (fun y hy => hp y (List.Mem.tail x hy)) l hmem

private theorem walkSlippage_cons (pBench : Int) (lvl : BidLevel) (rest : List BidLevel) (q : Int) :
    walkSlippage pBench (lvl :: rest) q =
      if q ≤ 0 then 0
      else
        let take := if q ≤ lvl.size then q else lvl.size
        take * (pBench - lvl.price) + walkSlippage pBench rest (q - take) := by
  simp only [walkSlippage, walkFilled, walkProceeds]
  split
  · simp
  · rw [Int.mul_add, Int.mul_sub, Int.mul_comm pBench _]
    omega

private theorem walkSlippage_nonneg (pBench : Int) (book : List BidLevel) (q : Int)
    (hbook : ∀ l ∈ book, l.price ≤ pBench ∧ 0 ≤ l.size) (hq : 0 ≤ q) :
    0 ≤ walkSlippage pBench book q := by
  induction book generalizing q with
  | nil => simp [walkSlippage, walkFilled, walkProceeds]
  | cons lvl rest ih =>
    rw [walkSlippage_cons]
    by_cases hq0 : q ≤ 0
    · simp [hq0]
    · simp only [hq0, ↓reduceIte]
      have hlv := hbook lvl (List.Mem.head rest)
      have hrest : ∀ l ∈ rest, l.price ≤ pBench ∧ 0 ≤ l.size :=
        fun l hl => hbook l (List.Mem.tail lvl hl)
      let tk := if q ≤ lvl.size then q else lvl.size
      have htk0 : 0 ≤ tk := by dsimp only [tk]; split <;> omega
      have hrem0 : 0 ≤ q - tk := by dsimp only [tk]; split <;> omega
      have hterm : 0 ≤ tk * (pBench - lvl.price) := Int.mul_nonneg htk0 (by omega)
      have htail := ih (q - tk) hrest hrem0
      change 0 ≤ tk * (pBench - lvl.price) + walkSlippage pBench rest (q - tk)
      omega

private inductive AskBookThinner : List AskLevel → List AskLevel → Prop
  | nil : AskBookThinner [] []
  | cons {l1 l2 : AskLevel} {r1 r2 : List AskLevel} :
      l1.price = l2.price → l1.size ≤ l2.size →
      AskBookThinner r1 r2 → AskBookThinner (l1 :: r1) (l2 :: r2)

private theorem sortedAsks_head_le_all {l : AskLevel} {rest : List AskLevel}
    (hs : SortedAsks (l :: rest)) : ∀ x ∈ rest, l.price ≤ x.price := by
  induction rest generalizing l with
  | nil => intro x hx; cases hx
  | cons l2 tl ih =>
    cases hs with
    | cons hle hrest =>
      intro x hx
      cases hx with
      | head => exact hle
      | tail _ hmem => exact Int.le_trans hle (ih hrest x hmem)

private theorem sortedAsks_tail {l : AskLevel} {rest : List AskLevel}
    (hs : SortedAsks (l :: rest)) : SortedAsks rest := by
  cases hs with
  | single => exact SortedAsks.nil
  | cons _ hrest => exact hrest

private def totalAskSize : List AskLevel → Int
  | [] => 0
  | lvl :: rest => lvl.size + totalAskSize rest

private theorem totalAskSize_nonneg {book : List AskLevel}
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) : 0 ≤ totalAskSize book := by
  induction book with
  | nil => exact Int.le_refl 0
  | cons lvl rest ih =>
    simp only [totalAskSize]
    have h1 := hsizes lvl (List.Mem.head rest)
    have h2 := ih (fun x hx => hsizes x (List.Mem.tail lvl hx))
    omega

private theorem walkAskCost_zero (book : List AskLevel) : walkAskCost book 0 = 0 := by
  cases book <;> simp [walkAskCost]

private theorem walkAskFilled_zero (book : List AskLevel) : walkAskFilled book 0 = 0 := by
  cases book <;> simp [walkAskFilled]

private theorem walkAskFilled_le_q (book : List AskLevel) (q : Int) (hq : 0 ≤ q)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    walkAskFilled book q ≤ q := by
  induction book generalizing q with
  | nil => simp [walkAskFilled, hq]
  | cons lvl rest ih =>
    simp only [walkAskFilled]
    split
    · omega
    · have hl : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
      have hrest : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
      split
      · rw [Int.sub_self, walkAskFilled_zero]; omega
      · have ih1 := ih (q - lvl.size) (by omega) hrest
        omega

private theorem walkAskFilled_le_totalAskSize (book : List AskLevel) (q : Int) (hq : 0 ≤ q)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) :
    walkAskFilled book q ≤ totalAskSize book := by
  induction book generalizing q with
  | nil => simp [walkAskFilled, totalAskSize]
  | cons lvl rest ih =>
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    have htsr : 0 ≤ totalAskSize rest := totalAskSize_nonneg hsr
    simp only [walkAskFilled, totalAskSize]
    split
    · omega
    · split
      · rw [Int.sub_self, walkAskFilled_zero]; omega
      · have ih1 := ih (q - lvl.size) (by omega) hsr
        omega

private theorem walkAskFilled_marginal_cap (book : List AskLevel) (a d : Int)
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) (ha : 0 ≤ a) (hd : 0 ≤ d) :
    walkAskFilled book (a + d) ≤ walkAskFilled book a + d := by
  induction book generalizing a d with
  | nil => simp [walkAskFilled]; omega
  | cons lvl rest ih =>
    have hls : 0 ≤ lvl.size := hsizes lvl (List.Mem.head rest)
    have hsr : ∀ l ∈ rest, 0 ≤ l.size := fun l hm => hsizes l (List.Mem.tail lvl hm)
    by_cases had0 : a + d ≤ 0
    · have hd0 : d = 0 := by omega
      have ha0 : a = 0 := by omega
      subst ha0; subst hd0
      simp [walkAskFilled_zero]
    · by_cases ha0 : a ≤ 0
      · have haz : a = 0 := by omega
        subst haz
        have hdn0 : ¬ d ≤ 0 := by omega
        simp only [Int.zero_add, walkAskFilled_zero]
        simp only [walkAskFilled, hdn0, ↓reduceIte]
        by_cases hdl : d ≤ lvl.size
        · simp only [hdl, ↓reduceIte, Int.sub_self, walkAskFilled_zero]; omega
        · simp only [hdl, ↓reduceIte]
          have hih := ih 0 (d - lvl.size) hsr (by omega) (by omega)
          rw [Int.zero_add, walkAskFilled_zero, Int.zero_add] at hih
          omega
      · simp only [walkAskFilled, had0, ha0, ↓reduceIte]
        by_cases hadl : a + d ≤ lvl.size
        · have hal : a ≤ lvl.size := by omega
          simp only [hadl, hal, ↓reduceIte, Int.sub_self, walkAskFilled_zero]; omega
        · simp only [hadl, ↓reduceIte]
          by_cases hal : a ≤ lvl.size
          · simp only [hal, ↓reduceIte, Int.sub_self, walkAskFilled_zero]
            have hih := ih 0 (a + d - lvl.size) hsr (by omega) (by omega)
            rw [Int.zero_add, walkAskFilled_zero, Int.zero_add] at hih
            omega
          · simp only [hal, ↓reduceIte]
            have hih := ih (a - lvl.size) d hsr (by omega) hd
            have heq : a + d - lvl.size = (a - lvl.size) + d := by omega
            rw [heq]
            omega

private theorem walkAskCost_marginal_floor (book : List AskLevel) (pFloor a d : Int)
    (hp : ∀ l ∈ book, pFloor ≤ l.price) (hsizes : ∀ l ∈ book, 0 ≤ l.size)
    (ha : 0 ≤ a) (hd : 0 ≤ d) (htot : a + d ≤ totalAskSize book) :
    walkAskCost book a + d * pFloor ≤ walkAskCost book (a + d) := by
  induction book generalizing a d with
  | nil =>
    simp only [totalAskSize] at htot
    have ha0 : a = 0 := by omega
    have hd0 : d = 0 := by omega
    subst ha0; subst hd0
    simp [walkAskCost]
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
        simp only [Int.zero_add, walkAskCost_zero]
        simp only [walkAskCost, hdn0, ↓reduceIte]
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
      · simp only [walkAskCost, had0, ha0, ↓reduceIte]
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

private theorem askBookThinner_filled_le {b1 b2 : List AskLevel}
    (ht : AskBookThinner b1 b2) (hs1 : ∀ l ∈ b1, 0 ≤ l.size) (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → walkAskFilled b1 q ≤ walkAskFilled b2 q := by
  induction ht with
  | nil => intro q _; simp [walkAskFilled]
  | @cons l1 l2 r1 r2 _ hsz _ ih =>
    intro q hq
    have hsr1 : ∀ x ∈ r1, 0 ≤ x.size := fun x hx => hs1 x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    simp only [walkAskFilled]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by
        dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by
        dsimp only [take2]; split <;> omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hcap := walkAskFilled_marginal_cap r1 (q - take2) (take2 - take1) hsr1 hq2Nonneg (by omega)
      have hih := ih hsr1 hsr2 (q - take2) hq2Nonneg
      change take1 + walkAskFilled r1 (q - take1) ≤ take2 + walkAskFilled r2 (q - take2)
      rw [hdecomp]
      omega

private theorem askBookThinner_cost_ge {b1 b2 : List AskLevel}
    (ht : AskBookThinner b1 b2) (hs : SortedAsks b1)
    (hs1 : ∀ l ∈ b1, 0 ≤ l.size) (hs2 : ∀ l ∈ b2, 0 ≤ l.size) :
    ∀ q : Int, 0 ≤ q → q ≤ totalAskSize b1 → walkAskCost b2 q ≤ walkAskCost b1 q := by
  induction ht with
  | nil =>
    intro q hq htot
    simp only [totalAskSize] at htot
    have hqz : q = 0 := by omega
    subst hqz
    simp [walkAskCost]
  | @cons l1 l2 r1 r2 hprice hsz _ ih =>
    intro q hq htot
    have hsortedTail : SortedAsks r1 := sortedAsks_tail hs
    have hfloorTail : ∀ x ∈ r1, l1.price ≤ x.price := sortedAsks_head_le_all hs
    have hsr1 : ∀ x ∈ r1, 0 ≤ x.size := fun x hx => hs1 x (List.Mem.tail l1 hx)
    have hsr2 : ∀ x ∈ r2, 0 ≤ x.size := fun x hx => hs2 x (List.Mem.tail l2 hx)
    have htsr1 : 0 ≤ totalAskSize r1 := totalAskSize_nonneg hsr1
    simp only [totalAskSize] at htot
    simp only [walkAskCost]
    split
    · exact Int.le_refl 0
    · let take1 := if q ≤ l1.size then q else l1.size
      let take2 := if q ≤ l2.size then q else l2.size
      have htakeLe : take1 ≤ take2 := by dsimp only [take1, take2]; split <;> split <;> omega
      have hq2Nonneg : 0 ≤ q - take2 := by dsimp only [take2]; split <;> omega
      have hdeltaNonneg : 0 ≤ take2 - take1 := by omega
      have hrem1Le : q - take1 ≤ totalAskSize r1 := by dsimp only [take1]; split <;> omega
      have hdecomp : q - take1 = (q - take2) + (take2 - take1) := by omega
      have hfloor := walkAskCost_marginal_floor r1 l1.price (q - take2) (take2 - take1)
        hfloorTail hsr1 hq2Nonneg hdeltaNonneg (by omega)
      have hih := ih hsortedTail hsr1 hsr2 (q - take2) hq2Nonneg (by omega)
      have hlin : take1 * l1.price + (take2 - take1) * l1.price = take2 * l2.price := by
        rw [← Int.add_mul, hprice]
        congr 1
        omega
      change take2 * l2.price + walkAskCost r2 (q - take2) ≤
        take1 * l1.price + walkAskCost r1 (q - take1)
      rw [hdecomp]
      omega

private theorem scaleAskBook_sorted {book : List AskLevel} {d dScale : Int}
    (hs : SortedAsks book) : SortedAsks (scaleAskBook d dScale book) := by
  induction hs with
  | nil => exact SortedAsks.nil
  | single l => exact SortedAsks.single _
  | cons hle _ ih => exact SortedAsks.cons hle ih

private theorem scaleAskBook_thinner {book : List AskLevel} {d1 d2 dScale : Int}
    (hsizes : ∀ l ∈ book, 0 ≤ l.size) (hdScale : 0 < dScale) (hd : d1 ≤ d2) :
    AskBookThinner (scaleAskBook d1 dScale book) (scaleAskBook d2 dScale book) := by
  induction book with
  | nil => exact AskBookThinner.nil
  | cons l rest ih =>
    simp only [scaleAskBook, List.map_cons]
    refine AskBookThinner.cons rfl ?_ ?_
    · have hl : 0 ≤ l.size := hsizes l (List.Mem.head rest)
      exact Int.ediv_le_ediv hdScale (mul_le_mul_of_nonneg_left_int hd hl)
    · exact ih (fun x hx => hsizes x (List.Mem.tail l hx))

private theorem scaleAskBook_nonneg {book : List AskLevel} (d dScale : Int)
    (hp : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size) (hdScale : 0 < dScale) (hd : 0 ≤ d) :
    ∀ l ∈ scaleAskBook d dScale book, 0 ≤ l.price ∧ 0 ≤ l.size := by
  induction book with
  | nil => intro l hl; cases hl
  | cons x rest ih =>
    intro l hl
    cases hl with
    | head =>
      have hx := hp x (List.Mem.head rest)
      refine ⟨hx.1, Int.ediv_nonneg (Int.mul_nonneg hx.2 hd) (by omega)⟩
    | tail _ hmem =>
      exact ih (fun y hy => hp y (List.Mem.tail x hy)) l hmem

private theorem walkAskSlippage_cons (pBench : Int) (lvl : AskLevel) (rest : List AskLevel) (q : Int) :
    walkAskSlippage pBench (lvl :: rest) q =
      if q ≤ 0 then 0
      else
        let take := if q ≤ lvl.size then q else lvl.size
        take * (lvl.price - pBench) + walkAskSlippage pBench rest (q - take) := by
  simp only [walkAskSlippage, walkAskFilled, walkAskCost]
  split
  · simp
  · rw [Int.mul_add, Int.mul_sub, Int.mul_comm pBench _]
    omega

private theorem walkAskSlippage_nonneg (pBench : Int) (book : List AskLevel) (q : Int)
    (hbook : ∀ l ∈ book, pBench ≤ l.price ∧ 0 ≤ l.size) (hq : 0 ≤ q) :
    0 ≤ walkAskSlippage pBench book q := by
  induction book generalizing q with
  | nil => simp [walkAskSlippage, walkAskFilled, walkAskCost]
  | cons lvl rest ih =>
    rw [walkAskSlippage_cons]
    by_cases hq0 : q ≤ 0
    · simp [hq0]
    · simp only [hq0, ↓reduceIte]
      have hlv := hbook lvl (List.Mem.head rest)
      have hrest : ∀ l ∈ rest, pBench ≤ l.price ∧ 0 ≤ l.size :=
        fun l hl => hbook l (List.Mem.tail lvl hl)
      let tk := if q ≤ lvl.size then q else lvl.size
      have htk0 : 0 ≤ tk := by dsimp only [tk]; split <;> omega
      have hrem0 : 0 ≤ q - tk := by dsimp only [tk]; split <;> omega
      have hterm : 0 ≤ tk * (lvl.price - pBench) := Int.mul_nonneg htk0 (by omega)
      have htail := ih (q - tk) hrest hrem0
      change 0 ≤ tk * (lvl.price - pBench) + walkAskSlippage pBench rest (q - tk)
      omega

public section

theorem sorted_bid_walk_nondecreasing_slippage
    (pBench : Int) (book : List BidLevel) (q1 q2 : Int)
    (hbook : ∀ l ∈ book, l.price ≤ pBench ∧ 0 ≤ l.size)
    (hq1 : 0 ≤ q1) (hq : q1 ≤ q2) :
    walkSlippage pBench book q1 ≤ walkSlippage pBench book q2 := by
  induction book generalizing q1 q2 with
  | nil => simp [walkSlippage, walkFilled, walkProceeds]
  | cons lvl rest ih =>
    have hlv := hbook lvl (List.Mem.head rest)
    have hrest : ∀ l ∈ rest, l.price ≤ pBench ∧ 0 ≤ l.size :=
      fun l hl => hbook l (List.Mem.tail lvl hl)
    rw [walkSlippage_cons pBench lvl rest q1, walkSlippage_cons pBench lvl rest q2]
    by_cases h1 : q1 ≤ 0
    · simp only [h1, ↓reduceIte]
      by_cases h2 : q2 ≤ 0
      · simp [h2]
      · simp only [h2, ↓reduceIte]
        let tk2 := if q2 ≤ lvl.size then q2 else lvl.size
        have htk2 : 0 ≤ tk2 := by dsimp only [tk2]; split <;> omega
        have hrem2 : 0 ≤ q2 - tk2 := by dsimp only [tk2]; split <;> omega
        have hterm : 0 ≤ tk2 * (pBench - lvl.price) := Int.mul_nonneg htk2 (by omega)
        have htail := walkSlippage_nonneg pBench rest (q2 - tk2) hrest hrem2
        change 0 ≤ tk2 * (pBench - lvl.price) + walkSlippage pBench rest (q2 - tk2)
        omega
    · have h2 : ¬ q2 ≤ 0 := by omega
      simp only [h1, h2, ↓reduceIte]
      let tk1 := if q1 ≤ lvl.size then q1 else lvl.size
      let tk2 := if q2 ≤ lvl.size then q2 else lvl.size
      have htkLe : tk1 ≤ tk2 := by dsimp only [tk1, tk2]; split <;> split <;> omega
      have hrem1 : 0 ≤ q1 - tk1 := by dsimp only [tk1]; split <;> omega
      have hremLe : q1 - tk1 ≤ q2 - tk2 := by dsimp only [tk1, tk2]; split <;> split <;> omega
      have hterm : tk1 * (pBench - lvl.price) ≤ tk2 * (pBench - lvl.price) :=
        mul_le_mul_of_nonneg_right_int htkLe (by omega)
      have htail := ih (q1 - tk1) (q2 - tk2) hrest hrem1 hremLe
      change tk1 * (pBench - lvl.price) + walkSlippage pBench rest (q1 - tk1) ≤
        tk2 * (pBench - lvl.price) + walkSlippage pBench rest (q2 - tk2)
      omega

theorem depth_retention_proceeds_monotone
    (book : List BidLevel) (d1 d2 dScale q : Int)
    (hsort : SortedBids book) (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale) (hd1 : 0 ≤ d1) (hd : d1 ≤ d2) (hq : 0 ≤ q) :
    walkProceeds (scaleBook d1 dScale book) q ≤
      walkProceeds (scaleBook d2 dScale book) q ∧
    walkFilled (scaleBook d1 dScale book) q ≤
      walkFilled (scaleBook d2 dScale book) q := by
  have hthin := scaleBook_thinner (fun l hl => (hbook l hl).2) hdScale hd
  have hnn1 := scaleBook_nonneg d1 dScale hbook hdScale hd1
  have hnn2 := scaleBook_nonneg d2 dScale hbook hdScale (by omega)
  refine ⟨?_, ?_⟩
  · exact bookThinner_proceeds_le hthin (scaleBook_sorted hsort) hnn1
      (fun l hl => (hnn2 l hl).2) q hq
  · exact bookThinner_filled_le hthin (fun l hl => (hnn1 l hl).2)
      (fun l hl => (hnn2 l hl).2) q hq

theorem worst_depth_headroom_dominates
    (book : List BidLevel)
    (collateral markPrice entryPrice posSize qStar B dMin d dScale : Int)
    (hsort : SortedBids book) (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale) (hdMin : 0 ≤ dMin) (hd : dMin ≤ d) (hq : 0 ≤ qStar)
    (hfull : walkFilled (scaleBook dMin dScale book) qStar = qStar)
    (hhead : B ≤ postReductionEquity collateral markPrice entryPrice posSize qStar
                   (scaleBook dMin dScale book)) :
    walkFilled (scaleBook d dScale book) qStar = qStar ∧
    B ≤ postReductionEquity collateral markPrice entryPrice posSize qStar
          (scaleBook d dScale book) := by
  have ⟨hproc, hfill⟩ :=
    depth_retention_proceeds_monotone book dMin d dScale qStar hsort hbook hdScale hdMin hd hq
  have hnn := scaleBook_nonneg d dScale hbook hdScale (by omega)
  have hcap := walkFilled_le_q (scaleBook d dScale book) qStar hq (fun l hl => (hnn l hl).2)
  refine ⟨by omega, ?_⟩
  simp only [postReductionEquity] at hhead ⊢
  omega

theorem sorted_ask_walk_nondecreasing_slippage
    (pBench : Int) (book : List AskLevel) (q1 q2 : Int)
    (hbook : ∀ l ∈ book, pBench ≤ l.price ∧ 0 ≤ l.size)
    (hq1 : 0 ≤ q1) (hq : q1 ≤ q2) :
    walkAskSlippage pBench book q1 ≤ walkAskSlippage pBench book q2 := by
  induction book generalizing q1 q2 with
  | nil => simp [walkAskSlippage, walkAskFilled, walkAskCost]
  | cons lvl rest ih =>
    have hlv := hbook lvl (List.Mem.head rest)
    have hrest : ∀ l ∈ rest, pBench ≤ l.price ∧ 0 ≤ l.size :=
      fun l hl => hbook l (List.Mem.tail lvl hl)
    rw [walkAskSlippage_cons pBench lvl rest q1, walkAskSlippage_cons pBench lvl rest q2]
    by_cases h1 : q1 ≤ 0
    · simp only [h1, ↓reduceIte]
      by_cases h2 : q2 ≤ 0
      · simp [h2]
      · simp only [h2, ↓reduceIte]
        let tk2 := if q2 ≤ lvl.size then q2 else lvl.size
        have htk2 : 0 ≤ tk2 := by dsimp only [tk2]; split <;> omega
        have hrem2 : 0 ≤ q2 - tk2 := by dsimp only [tk2]; split <;> omega
        have hterm : 0 ≤ tk2 * (lvl.price - pBench) := Int.mul_nonneg htk2 (by omega)
        have htail := walkAskSlippage_nonneg pBench rest (q2 - tk2) hrest hrem2
        change 0 ≤ tk2 * (lvl.price - pBench) + walkAskSlippage pBench rest (q2 - tk2)
        omega
    · have h2 : ¬ q2 ≤ 0 := by omega
      simp only [h1, h2, ↓reduceIte]
      let tk1 := if q1 ≤ lvl.size then q1 else lvl.size
      let tk2 := if q2 ≤ lvl.size then q2 else lvl.size
      have htkLe : tk1 ≤ tk2 := by dsimp only [tk1, tk2]; split <;> split <;> omega
      have hrem1 : 0 ≤ q1 - tk1 := by dsimp only [tk1]; split <;> omega
      have hremLe : q1 - tk1 ≤ q2 - tk2 := by dsimp only [tk1, tk2]; split <;> split <;> omega
      have hterm : tk1 * (lvl.price - pBench) ≤ tk2 * (lvl.price - pBench) :=
        mul_le_mul_of_nonneg_right_int htkLe (by omega)
      have htail := ih (q1 - tk1) (q2 - tk2) hrest hrem1 hremLe
      change tk1 * (lvl.price - pBench) + walkAskSlippage pBench rest (q1 - tk1) ≤
        tk2 * (lvl.price - pBench) + walkAskSlippage pBench rest (q2 - tk2)
      omega

theorem ask_depth_retention_cost_monotone
    (book : List AskLevel) (d1 d2 dScale q : Int)
    (hsort : SortedAsks book) (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale) (hd1 : 0 ≤ d1) (hd : d1 ≤ d2) (hq : 0 ≤ q) :
    walkAskFilled (scaleAskBook d1 dScale book) q ≤
      walkAskFilled (scaleAskBook d2 dScale book) q ∧
    (walkAskFilled (scaleAskBook d1 dScale book) q = q →
      walkAskCost (scaleAskBook d2 dScale book) q ≤
        walkAskCost (scaleAskBook d1 dScale book) q) := by
  have hthin := scaleAskBook_thinner (fun l hl => (hbook l hl).2) hdScale hd
  have hnn1 := scaleAskBook_nonneg d1 dScale hbook hdScale hd1
  have hnn2 := scaleAskBook_nonneg d2 dScale hbook hdScale (by omega)
  refine ⟨?_, ?_⟩
  · exact askBookThinner_filled_le hthin (fun l hl => (hnn1 l hl).2)
      (fun l hl => (hnn2 l hl).2) q hq
  · intro hfull
    have hleTot : walkAskFilled (scaleAskBook d1 dScale book) q ≤
        totalAskSize (scaleAskBook d1 dScale book) :=
      walkAskFilled_le_totalAskSize (scaleAskBook d1 dScale book) q hq (fun l hl => (hnn1 l hl).2)
    exact askBookThinner_cost_ge hthin (scaleAskBook_sorted hsort)
      (fun l hl => (hnn1 l hl).2) (fun l hl => (hnn2 l hl).2) q hq (by omega)

theorem worst_ask_depth_headroom_dominates
    (book : List AskLevel)
    (collateral markPrice entryPrice posSize qStar B dMin d dScale : Int)
    (hsort : SortedAsks book) (hbook : ∀ l ∈ book, 0 ≤ l.price ∧ 0 ≤ l.size)
    (hdScale : 0 < dScale) (hdMin : 0 ≤ dMin) (hd : dMin ≤ d) (hq : 0 ≤ qStar)
    (hfull : walkAskFilled (scaleAskBook dMin dScale book) qStar = qStar)
    (hhead : B ≤ postReductionShortEquity collateral markPrice entryPrice posSize qStar
                   (scaleAskBook dMin dScale book)) :
    walkAskFilled (scaleAskBook d dScale book) qStar = qStar ∧
    B ≤ postReductionShortEquity collateral markPrice entryPrice posSize qStar
          (scaleAskBook d dScale book) := by
  have ⟨hfill, hcostImp⟩ :=
    ask_depth_retention_cost_monotone book dMin d dScale qStar hsort hbook hdScale hdMin hd hq
  have hcost := hcostImp hfull
  have hnn := scaleAskBook_nonneg d dScale hbook hdScale (by omega)
  have hcap := walkAskFilled_le_q (scaleAskBook d dScale book) qStar hq (fun l hl => (hnn l hl).2)
  refine ⟨by omega, ?_⟩
  simp only [postReductionShortEquity] at hhead ⊢
  omega

end

end GalahadCore.ExitWidth
