module

public import GalahadSpec

/-!
# Interval-STL Proof of Close (`GalahadCore.ProofOfClose`)

Formalizes Baird-Harapanahalli-Coogan (arXiv:2309.10686) Interval Signal Temporal
Logic soundness for Pyth oracle settlement windows:
1. `istl_yes_sound`: `YES` certifies `K < trueP` across every sample and every
   true price inside its confidence interval.
2. `istl_no_sound`: `NO` certifies existence of a non-missing sample whose entire
   confidence interval lies at or below `K`.
3. `istl_widening_never_flips`: widening confidence intervals (or degrading samples
   to missing) can only move decisive verdicts toward `INDETERMINATE`, never flip
   `YES ↔ NO`.
4. `istl_missing_sample_never_yes`: any missing sample blocks a false `YES`.
-/

namespace GalahadCore.ProofOfClose

private theorem extInt_le_trans {a b c : ExtInt} (h1 : a.le b) (h2 : b.le c) : a.le c := by
  cases a <;> cases b <;> cases c <;> simp only [ExtInt.le] at h1 h2 ⊢ <;>
    first | trivial | exact False.elim h1 | exact False.elim h2 | exact Int.le_trans h1 h2

private theorem extInt_min_le_min {a1 b1 a2 b2 : ExtInt}
    (ha : a1.le a2) (hb : b1.le b2) : (ExtInt.min a1 b1).le (ExtInt.min a2 b2) := by
  cases a1 <;> cases b1 <;> cases a2 <;> cases b2 <;>
    simp only [ExtInt.min, ExtInt.le] at ha hb ⊢ <;>
    first
    | trivial
    | exact False.elim ha
    | exact False.elim hb
    | omega
    | (split <;> omega)
    | (split <;> split <;> omega)

private theorem extInt_isPos_of_min {a b : ExtInt}
    (h : (ExtInt.min a b).isPos = true) : a.isPos = true ∧ b.isPos = true := by
  cases a <;> cases b <;> simp only [ExtInt.min, ExtInt.isPos] at h ⊢
  all_goals first
    | exact ⟨h, trivial⟩
    | exact ⟨trivial, h⟩
    | exact ⟨trivial, trivial⟩
    | exact ⟨h, rfl⟩
    | exact ⟨rfl, h⟩
    | exact ⟨rfl, rfl⟩
    | exact Bool.noConfusion h
    | (split at h <;> simp only [decide_eq_true_eq] at h ⊢ <;> exact ⟨by omega, by omega⟩)

private theorem extInt_isNonPos_of_min {a b : ExtInt}
    (h : (ExtInt.min a b).isNonPos = true) : a.isNonPos = true ∨ b.isNonPos = true := by
  cases a <;> cases b <;> simp only [ExtInt.min, ExtInt.isNonPos] at h ⊢
  all_goals first
    | exact Or.inl rfl
    | exact Or.inr rfl
    | exact Or.inl h
    | exact Or.inr h
    | exact Bool.noConfusion h
    | (split at h <;> simp only [decide_eq_true_eq] at h ⊢ <;>
        first | exact Or.inl (by omega) | exact Or.inr (by omega))

private theorem extInt_isPos_mono {a b : ExtInt}
    (hle : a.le b) (hp : a.isPos = true) : b.isPos = true := by
  cases a <;> cases b <;> simp only [ExtInt.le, ExtInt.isPos] at hle hp ⊢
  all_goals first
    | rfl
    | exact False.elim hle
    | exact Bool.noConfusion hp
    | (simp only [decide_eq_true_eq] at hp ⊢; omega)

private theorem extInt_not_both_pos_nonPos {a : ExtInt}
    (hp : a.isPos = true) (hn : a.isNonPos = true) : False := by
  cases a <;> simp only [ExtInt.isPos, ExtInt.isNonPos] at hp hn
  · exact Bool.noConfusion hp
  · simp only [decide_eq_true_eq] at hp hn
    omega
  · exact Bool.noConfusion hn

private theorem rhoLower_pos_mem {K : Int} {samples : List OracleSample}
    (hpos : (rhoLower K samples).isPos = true) :
    ∀ s ∈ samples, s.missing = false ∧ ∀ trueP : Int, s.price - s.conf ≤ trueP → K < trueP := by
  induction samples with
  | nil => intro s hs; cases hs
  | cons hd tl ih =>
    simp only [rhoLower] at hpos
    have ⟨hhead, htail⟩ := extInt_isPos_of_min hpos
    intro s hs
    cases hs with
    | head =>
      simp only [sampleLower] at hhead
      cases hm : hd.missing
      · simp only [hm, Bool.false_eq_true, ↓reduceIte, ExtInt.isPos, decide_eq_true_eq] at hhead
        exact ⟨rfl, fun trueP hlb => by omega⟩
      · simp only [hm, ↓reduceIte, ExtInt.isPos] at hhead
        exact Bool.noConfusion hhead
    | tail _ hmem =>
      exact ih htail s hmem

private theorem rhoUpper_nonPos_exists {K : Int} {samples : List OracleSample}
    (hnp : (rhoUpper K samples).isNonPos = true) :
    ∃ s ∈ samples, s.missing = false ∧ ∀ trueP : Int, trueP ≤ s.price + s.conf → trueP ≤ K := by
  induction samples with
  | nil =>
    simp only [rhoUpper, ExtInt.isNonPos] at hnp
    exact Bool.noConfusion hnp
  | cons hd tl ih =>
    simp only [rhoUpper] at hnp
    rcases extInt_isNonPos_of_min hnp with hhead | htail
    · simp only [sampleUpper] at hhead
      cases hm : hd.missing
      · simp only [hm, Bool.false_eq_true, ↓reduceIte, ExtInt.isNonPos, decide_eq_true_eq] at hhead
        exact ⟨hd, List.Mem.head tl, hm, fun trueP hub => by omega⟩
      · simp only [hm, ↓reduceIte, ExtInt.isNonPos] at hhead
        exact Bool.noConfusion hhead
    · rcases ih htail with ⟨s, hmem, hm, hub⟩
      exact ⟨s, List.Mem.tail hd hmem, hm, hub⟩

private theorem rhoLower_le_rhoUpper {K : Int} {samples : List OracleSample}
    (hconf : ∀ s ∈ samples, 0 ≤ s.conf) :
    (rhoLower K samples).le (rhoUpper K samples) := by
  induction samples with
  | nil => simp [rhoLower, rhoUpper, ExtInt.le]
  | cons hd tl ih =>
    simp only [rhoLower, rhoUpper]
    apply extInt_min_le_min
    · simp only [sampleLower, sampleUpper]
      cases hd.missing
      · simp only [Bool.false_eq_true, ↓reduceIte, ExtInt.le]
        have hc := hconf hd (List.Mem.head tl)
        omega
      · simp [ExtInt.le]
    · exact ih (fun s hs => hconf s (List.Mem.tail hd hs))

private theorem rho_widened_bounds {K : Int} {xs ys : List OracleSample}
    (hw : SamplesWidened xs ys) :
    (rhoLower K ys).le (rhoLower K xs) ∧ (rhoUpper K xs).le (rhoUpper K ys) := by
  induction hw with
  | nil => exact ⟨by simp [rhoLower, ExtInt.le], by simp [rhoUpper, ExtInt.le]⟩
  | @cons s s' _ _ hs _ ih =>
    rcases hs with ⟨hp, hmiss | ⟨hm, hc⟩⟩
    · refine ⟨extInt_min_le_min ?_ ih.1, extInt_min_le_min ?_ ih.2⟩
      · simp [sampleLower, hmiss, ExtInt.le]
      · simp only [sampleUpper, hmiss, ↓reduceIte]
        cases s.missing <;> simp [ExtInt.le]
    · refine ⟨extInt_min_le_min ?_ ih.1, extInt_min_le_min ?_ ih.2⟩
      · simp only [sampleLower, hm, Bool.false_eq_true, ↓reduceIte]
        cases s'.missing
        · simp only [Bool.false_eq_true, ↓reduceIte, ExtInt.le]; omega
        · simp [ExtInt.le]
      · simp only [sampleUpper, hm, Bool.false_eq_true, ↓reduceIte]
        cases s'.missing
        · simp only [Bool.false_eq_true, ↓reduceIte, ExtInt.le]; omega
        · simp [ExtInt.le]

private theorem rhoLower_eq_negInf_of_missing {K : Int} {samples : List OracleSample}
    {s : OracleSample} (hmem : s ∈ samples) (hmiss : s.missing = true) :
    rhoLower K samples = .negInf := by
  induction samples with
  | nil => cases hmem
  | cons hd tl ih =>
    simp only [rhoLower]
    cases hmem with
    | head =>
      simp [sampleLower, hmiss, ExtInt.min]
    | tail _ htl =>
      rw [ih htl]
      cases sampleLower K hd <;> rfl

public section

theorem istl_yes_sound (K : Int) (samples : List OracleSample)
    (hyes : closeVerdict K samples = .yes) :
    ∀ s ∈ samples, s.missing = false ∧
      ∀ trueP : Int, s.price - s.conf ≤ trueP → K < trueP := by
  simp only [closeVerdict] at hyes
  split at hyes
  · exact CloseVerdict.noConfusion hyes
  · split at hyes
    · rename_i hpos
      exact rhoLower_pos_mem hpos
    · split at hyes <;> exact CloseVerdict.noConfusion hyes

theorem istl_no_sound (K : Int) (samples : List OracleSample)
    (hno : closeVerdict K samples = .no) :
    ∃ s ∈ samples, s.missing = false ∧
      ∀ trueP : Int, trueP ≤ s.price + s.conf → trueP ≤ K := by
  simp only [closeVerdict] at hno
  split at hno
  · exact CloseVerdict.noConfusion hno
  · split at hno
    · exact CloseVerdict.noConfusion hno
    · split at hno
      · rename_i hnp
        exact rhoUpper_nonPos_exists hnp
      · exact CloseVerdict.noConfusion hno

theorem istl_widening_never_flips (K : Int) (xs ys : List OracleSample)
    (hw : SamplesWidened xs ys) (hconf : ∀ s ∈ xs, 0 ≤ s.conf) :
    (closeVerdict K xs = .yes → closeVerdict K ys ≠ .no) ∧
    (closeVerdict K xs = .no → closeVerdict K ys ≠ .yes) := by
  have ⟨hlo, hhi⟩ := rho_widened_bounds (K := K) hw
  have hlu : (rhoLower K xs).le (rhoUpper K xs) := rhoLower_le_rhoUpper hconf
  refine ⟨?_, ?_⟩
  · intro hxs hys
    have hposLo : (rhoLower K xs).isPos = true := by
      simp only [closeVerdict] at hxs
      split at hxs
      · exact CloseVerdict.noConfusion hxs
      · split at hxs
        · assumption
        · split at hxs <;> exact CloseVerdict.noConfusion hxs
    have hnpHi : (rhoUpper K ys).isNonPos = true := by
      simp only [closeVerdict] at hys
      split at hys
      · exact CloseVerdict.noConfusion hys
      · split at hys
        · exact CloseVerdict.noConfusion hys
        · split at hys
          · assumption
          · exact CloseVerdict.noConfusion hys
    have hposHi : (rhoUpper K ys).isPos = true :=
      extInt_isPos_mono (extInt_le_trans hlu hhi) hposLo
    exact extInt_not_both_pos_nonPos hposHi hnpHi
  · intro hxs hys
    have hnpHi : (rhoUpper K xs).isNonPos = true := by
      simp only [closeVerdict] at hxs
      split at hxs
      · exact CloseVerdict.noConfusion hxs
      · split at hxs
        · exact CloseVerdict.noConfusion hxs
        · split at hxs
          · assumption
          · exact CloseVerdict.noConfusion hxs
    have hposLo : (rhoLower K ys).isPos = true := by
      simp only [closeVerdict] at hys
      split at hys
      · exact CloseVerdict.noConfusion hys
      · split at hys
        · assumption
        · split at hys <;> exact CloseVerdict.noConfusion hys
    have hposHi : (rhoUpper K xs).isPos = true :=
      extInt_isPos_mono (extInt_le_trans hlo hlu) hposLo
    exact extInt_not_both_pos_nonPos hposHi hnpHi

theorem istl_missing_sample_never_yes
    (K : Int) (samples : List OracleSample) (s : OracleSample)
    (hmem : s ∈ samples) (hmiss : s.missing = true) :
    closeVerdict K samples ≠ .yes := by
  intro hyes
  have hneg : rhoLower K samples = .negInf := rhoLower_eq_negInf_of_missing hmem hmiss
  simp only [closeVerdict, hneg, ExtInt.isPos] at hyes
  split at hyes
  · exact CloseVerdict.noConfusion hyes
  · simp only [Bool.false_eq_true, ↓reduceIte] at hyes
    split at hyes <;> exact CloseVerdict.noConfusion hyes

end

end GalahadCore.ProofOfClose
