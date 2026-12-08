module

public import Std

/-!
# Proof-Independent Specification Core for `GalahadCore` (`GalahadSpec`)

Contains ONLY pure specification types, structures (strictly data fields — zero
`Prop` fields per `StructurePropField` anti-vacuity discipline), inductive
relations, and computable/specification predicates across all 7 Galahad formal
verification pillars. Zero theorem proofs and zero imports of `GalahadCore.*`.
-/

@[expose] public section

namespace GalahadCore

/-- Primitive finite sum over `Fin n`, bypassing heavy typeclass overhead. -/
def sumFin : (n : Nat) → (Fin n → Int) → Int
  | 0, _ => 0
  | k + 1, f => sumFin k (fun i => f i.castSucc) + f (Fin.last k)

/-- Positive part `[z]_+ = max(0, z)`. -/
def posPart (z : Int) : Int :=
  if 0 ≤ z then z else 0

-- =============================================================================
-- Pillar 1: RangeWeld & Farkas Dual Infeasibility (GAUGELOCK)
-- =============================================================================
namespace RangeWeld

def yesPayoff (K S : Int) : Int :=
  if K < S then 1 else 0

def noPayoff (K S : Int) : Int :=
  if S ≤ K then 1 else 0

def bandPayoff (K1 K2 S : Int) : Int :=
  if K1 < S ∧ S ≤ K2 then 1 else 0

def weldPortfolioPayoff (K1 K2 S q scale : Int) : Int :=
  q * scale * (yesPayoff K1 S + noPayoff K2 S)

end RangeWeld

-- =============================================================================
-- Pillar 2: SIGMOID Binary-Perp Solvency & Bregman Reserve Invariant
-- =============================================================================
namespace SigmoidSolvency

def badDebt (equity : Int) : Int :=
  posPart (-equity)

def longTerminalEquity (C0 x p0 outcome : Int) : Int :=
  C0 + x * (outcome - p0)

def shortTerminalEquity (C0 x p0 outcome : Int) : Int :=
  C0 + x * (p0 - outcome)

def longTelescopedEquity (C0 x p0 qMark outcome : Int) : Int :=
  (C0 + x * (qMark - p0)) + x * (outcome - qMark)

/-- Resolution-aware leverage glidepath cap converging to `1` at `stepsToExpiry = 0`. -/
def leverageCap (stepsToExpiry maxLev : Nat) : Nat :=
  if stepsToExpiry = 0 then 1 else 1 + min stepsToExpiry (maxLev - 1)

structure SettlementEvent where
  fee : Int
  collateral : Int
  payout : Int
  deriving DecidableEq, Repr

/-- Self-financing reserve update: trader collateral absorbs payout first; reserve covers excess. -/
def reserveStep (reserve : Int) (ev : SettlementEvent) : Int :=
  reserve + ev.fee - posPart (ev.payout - ev.collateral)

/-- Inductive gating predicate for a sequence of settlement events. -/
def eventsGated (reserve : Int) : List SettlementEvent → Prop
  | [] => True
  | ev :: rest =>
    0 ≤ ev.fee ∧ ev.payout ≤ reserve + ev.collateral ∧
      eventsGated (reserveStep reserve ev) rest

def runReserve (reserve : Int) : List SettlementEvent → Int
  | [] => reserve
  | ev :: rest => runReserve (reserveStep reserve ev) rest

end SigmoidSolvency

-- =============================================================================
-- Pillar 3: HOLONOMY Coboundary Exactness & Borromean 3-Way Obstruction
-- =============================================================================
namespace Holonomy

def indicatorInt (b : Bool) : Int :=
  if b then 1 else 0

def coherentProb {k : Nat} (w : Fin k → Int) (E : Fin k → Bool) : Int :=
  sumFin k (fun s => w s * indicatorInt (E s))

def ladderResidual (p1 p2 : Int) : Int :=
  posPart (p2 - p1)

def exclusionResidual (D p1 p2 : Int) : Int :=
  posPart (p1 + p2 - D)

def partitionResidual {m : Nat} (D : Int) (ps : Fin m → Int) : Int :=
  (sumFin m ps - D) * (sumFin m ps - D)

def coboundaryEnergy (r : Int) : Int :=
  r * r

/-- Admissible world states for 3 mutually exclusive events: `(0,0,0), (1,0,0), (0,1,0), (0,0,1)`. -/
def borromeanEvent (i : Fin 3) (s : Fin 4) : Bool :=
  match i.val, s.val with
  | 0, 1 => true
  | 1, 2 => true
  | 2, 3 => true
  | _, _ => false

/-- Quoted prices `(40, 40, 40)` on scale `D = 100`: pairwise consistent, 3-way Dutch-book. -/
def borromeanQuote : Fin 3 → Int
  | _ => 40

/-- Short-YES basket trade `t = (-1, -1, -1)` locking guaranteed `+20` profit in all 4 worlds. -/
def borromeanTrade : Fin 3 → Int
  | _ => -1

end Holonomy

-- =============================================================================
-- Pillar 4: Interval-STL Proof of Close
-- =============================================================================
namespace ProofOfClose

inductive ExtInt where
  | negInf
  | finite (v : Int)
  | posInf
  deriving DecidableEq, Repr

def ExtInt.min : ExtInt → ExtInt → ExtInt
  | .negInf, _ => .negInf
  | _, .negInf => .negInf
  | .posInf, y => y
  | x, .posInf => x
  | .finite a, .finite b => .finite (if a ≤ b then a else b)

def ExtInt.le : ExtInt → ExtInt → Prop
  | .negInf, _ => True
  | _, .posInf => True
  | .finite a, .finite b => a ≤ b
  | .finite _, .negInf => False
  | .posInf, .finite _ => False
  | .posInf, .negInf => False

def ExtInt.isPos : ExtInt → Bool
  | .posInf => true
  | .finite v => decide (0 < v)
  | .negInf => false

def ExtInt.isNonPos : ExtInt → Bool
  | .negInf => true
  | .finite v => decide (v ≤ 0)
  | .posInf => false

structure OracleSample where
  price : Int
  conf : Int
  missing : Bool
  deriving DecidableEq, Repr

inductive CloseVerdict where
  | yes
  | no
  | indeterminate
  deriving DecidableEq, Repr

def sampleLower (K : Int) (s : OracleSample) : ExtInt :=
  if s.missing then .negInf else .finite (s.price - s.conf - K)

def sampleUpper (K : Int) (s : OracleSample) : ExtInt :=
  if s.missing then .posInf else .finite (s.price + s.conf - K)

def rhoLower (K : Int) : List OracleSample → ExtInt
  | [] => .posInf
  | s :: rest => ExtInt.min (sampleLower K s) (rhoLower K rest)

def rhoUpper (K : Int) : List OracleSample → ExtInt
  | [] => .posInf
  | s :: rest => ExtInt.min (sampleUpper K s) (rhoUpper K rest)

def closeVerdict (K : Int) (samples : List OracleSample) : CloseVerdict :=
  if samples.isEmpty then .indeterminate
  else if (rhoLower K samples).isPos then .yes
  else if (rhoUpper K samples).isNonPos then .no
  else .indeterminate

/-- Pointwise confidence widening (or degradation to missing) on a single sample. -/
def sampleWidened (s s' : OracleSample) : Prop :=
  s'.price = s.price ∧ (s'.missing = true ∨ (s.missing = false ∧ s.conf ≤ s'.conf))

/-- Pointwise widening across aligned sample windows. -/
inductive SamplesWidened : List OracleSample → List OracleSample → Prop
  | nil : SamplesWidened [] []
  | cons {s s' : OracleSample} {xs ys : List OracleSample} :
      sampleWidened s s' → SamplesWidened xs ys → SamplesWidened (s :: xs) (s' :: ys)

end ProofOfClose

-- =============================================================================
-- Pillar 5: ExitWidth Monotone Orderbook Execution & Headroom
-- =============================================================================
namespace ExitWidth

structure BidLevel where
  price : Int
  size : Int
  deriving DecidableEq, Repr

/-- Strictly non-increasing L2 bid prices. -/
inductive SortedBids : List BidLevel → Prop
  | nil : SortedBids []
  | single (l : BidLevel) : SortedBids [l]
  | cons {l1 l2 : BidLevel} {rest : List BidLevel} :
      l2.price ≤ l1.price → SortedBids (l2 :: rest) → SortedBids (l1 :: l2 :: rest)

def walkProceeds (book : List BidLevel) (q : Int) : Int :=
  match book with
  | [] => 0
  | lvl :: rest =>
    if q ≤ 0 then 0
    else
      let take := if q ≤ lvl.size then q else lvl.size
      take * lvl.price + walkProceeds rest (q - take)

def walkFilled (book : List BidLevel) (q : Int) : Int :=
  match book with
  | [] => 0
  | lvl :: rest =>
    if q ≤ 0 then 0
    else
      let take := if q ≤ lvl.size then q else lvl.size
      take + walkFilled rest (q - take)

def walkSlippage (pBench : Int) (book : List BidLevel) (q : Int) : Int :=
  pBench * walkFilled book q - walkProceeds book q

/-- Scale every bid level's size by depth retention `d / dScale`. -/
def scaleBook (d dScale : Int) (book : List BidLevel) : List BidLevel :=
  book.map (fun lvl => { price := lvl.price, size := (lvl.size * d) / dScale })

/-- Post-reduction long equity headroom after selling `qStar` into the L2 bid book. -/
def postReductionEquity
    (collateral markPrice entryPrice posSize qStar : Int)
    (book : List BidLevel) : Int :=
  collateral + (walkProceeds book qStar - qStar * entryPrice) +
    (posSize - qStar) * (markPrice - entryPrice)

structure AskLevel where
  price : Int
  size : Int
  deriving DecidableEq, Repr

/-- Non-decreasing L2 ask prices (`l1.price ≤ l2.price`). -/
inductive SortedAsks : List AskLevel → Prop
  | nil : SortedAsks []
  | single (l : AskLevel) : SortedAsks [l]
  | cons {l1 l2 : AskLevel} {rest : List AskLevel} :
      l1.price ≤ l2.price → SortedAsks (l2 :: rest) → SortedAsks (l1 :: l2 :: rest)

def walkAskCost (book : List AskLevel) (q : Int) : Int :=
  match book with
  | [] => 0
  | lvl :: rest =>
    if q ≤ 0 then 0
    else
      let take := if q ≤ lvl.size then q else lvl.size
      take * lvl.price + walkAskCost rest (q - take)

def walkAskFilled (book : List AskLevel) (q : Int) : Int :=
  match book with
  | [] => 0
  | lvl :: rest =>
    if q ≤ 0 then 0
    else
      let take := if q ≤ lvl.size then q else lvl.size
      take + walkAskFilled rest (q - take)

def walkAskSlippage (pBench : Int) (book : List AskLevel) (q : Int) : Int :=
  walkAskCost book q - pBench * walkAskFilled book q

/-- Scale every ask level's size by depth retention `d / dScale`. -/
def scaleAskBook (d dScale : Int) (book : List AskLevel) : List AskLevel :=
  book.map (fun lvl => { price := lvl.price, size := (lvl.size * d) / dScale })

/-- Post-reduction short equity headroom after buying back `qStar` into the L2 ask book. -/
def postReductionShortEquity
    (collateral markPrice entryPrice posSize qStar : Int)
    (book : List AskLevel) : Int :=
  collateral + (qStar * entryPrice - walkAskCost book qStar) +
    (posSize - qStar) * (entryPrice - markPrice)

end ExitWidth

-- =============================================================================
-- Pillar 6: pm-AMM Fee Separation, Nezlobin-Tassy Scaling & Kelly / Meister KL
-- =============================================================================
namespace PmAmmKelly

/-- Exact discrete concavity (non-increasing secant slopes) on `Int`. -/
def DiscreteConcave (u : Int → Int) : Prop :=
  ∀ a b c : Int, a ≤ b → b ≤ c → (b - a) * (u c - u b) ≤ (c - b) * (u b - u a)

/-- Scaled log-tangent bound `ln(a/b) ≤ (a - b)/b - (a - b)^2 / (2 D^2)` for `0 < a, b ≤ D`. -/
def LogPinskerBound (u : Int → Int) (D scale : Int) : Prop :=
  ∀ a b : Int, 0 < a → a ≤ D → 0 < b → b ≤ D →
    2 * D * D * b * (u a - u b) ≤ scale * (2 * D * D * (a - b) - b * (a - b) * (a - b))

/-- Expected scaled Kelly log-growth under true belief `q` when sizing with belief `qHat`. -/
def kellyUtility (u : Int → Int) (D q qHat : Int) : Int :=
  q * u qHat + (D - q) * u (D - qHat)

structure PmAmmAccounting where
  lpUsdcPool : Int
  daoTreasury : Int
  creatorTreasury : Int
  deriving DecidableEq, Repr

/-- Predict `$PREDICT` honest fee routing: DAO + creator fees never enter `lpUsdcPool`. -/
def applyTradeWithProtocolFee
    (acc : PmAmmAccounting) (grossIn daoFee creatorFee : Int) : PmAmmAccounting :=
  { lpUsdcPool := acc.lpUsdcPool + (grossIn - daoFee - creatorFee)
    daoTreasury := acc.daoTreasury + daoFee
    creatorTreasury := acc.creatorTreasury + creatorFee }

def totalProtocolUsdc (acc : PmAmmAccounting) : Int :=
  acc.lpUsdcPool + acc.daoTreasury + acc.creatorTreasury

/-- Exact rational numerator & denominator of Nezlobin-Tassy LVR rate at `s = sqrt(dt)`. -/
def nezlobinLvrNum (ell sigma s : Int) : Int :=
  ell * sigma * sigma * s

def nezlobinLvrDen (sigma cZeta gamma s : Int) : Int :=
  2 * sigma * s + cZeta * gamma

end PmAmmKelly

-- =============================================================================
-- Pillar 7: Evo-CEGIS Adversarial Guardrails & Physical Impossibility Walls
-- =============================================================================
namespace EvoGuardrails

structure RebatePolicy where
  usdcFeeBps : Int
  daoBurnBps : Int
  totalUsdcRebateBps : Int
  yesNoRebateBps : Int
  deriving DecidableEq, Repr

def sybilWashPnl (pol : RebatePolicy) (usdcVol yesNoVol slipCost gasCost : Int) : Int :=
  usdcVol * (pol.totalUsdcRebateBps - pol.usdcFeeBps) +
    yesNoVol * pol.yesNoRebateBps - slipCost - gasCost

structure LpEpochRecord where
  dwellSlots : Nat
  minSnapshotStake : Int
  deriving DecidableEq, Repr

def eligibleStake (minDwell : Nat) (rec : LpEpochRecord) : Int :=
  if minDwell ≤ rec.dwellSlots then posPart rec.minSnapshotStake else 0

def lpRebateShareNum (minDwell : Nat) (budget : Int) (rec : LpEpochRecord) : Int :=
  budget * eligibleStake minDwell rec

def consumePrefix (book : List ExitWidth.BidLevel) (ahead : Int) : List ExitWidth.BidLevel :=
  match book with
  | [] => []
  | lvl :: rest =>
    if ahead ≤ 0 then lvl :: rest
    else if ahead < lvl.size then { price := lvl.price, size := lvl.size - ahead } :: rest
    else consumePrefix rest (ahead - lvl.size)

def scaleBookVec (dScale : Int) : List Int → List ExitWidth.BidLevel → List ExitWidth.BidLevel
  | [], _ => []
  | _, [] => []
  | d :: ds, lvl :: rest =>
    { price := lvl.price, size := (lvl.size * d) / dScale } :: scaleBookVec dScale ds rest

inductive RetentionDominates : List Int → List Int → Prop
  | nil : RetentionDominates [] []
  | cons {a b : Int} {xs ys : List Int} :
      0 ≤ a → a ≤ b → RetentionDominates xs ys → RetentionDominates (a :: xs) (b :: ys)

def sandwichNetScaled (qS pIn pOut feeBps D : Int) : Int :=
  qS * (pOut * (D - feeBps) - pIn * (D + feeBps))

def countCertYes (K : Int) : List ProofOfClose.OracleSample → Nat
  | [] => 0
  | s :: rest =>
    (if s.missing = false ∧ K < s.price - s.conf then 1 else 0) + countCertYes K rest

def countCertNo (K : Int) : List ProofOfClose.OracleSample → Nat
  | [] => 0
  | s :: rest =>
    (if s.missing = false ∧ s.price + s.conf ≤ K then 1 else 0) + countCertNo K rest

def robustCloseVerdict (K : Int) (f : Nat) (samples : List ProofOfClose.OracleSample) :
    ProofOfClose.CloseVerdict :=
  if samples.length ≤ 2 * f then .indeterminate
  else if samples.length - f ≤ countCertYes K samples then .yes
  else if f + 1 ≤ countCertNo K samples then .no
  else .indeterminate

def consumeAskPrefix (book : List ExitWidth.AskLevel) (ahead : Int) : List ExitWidth.AskLevel :=
  match book with
  | [] => []
  | lvl :: rest =>
    if ahead ≤ 0 then lvl :: rest
    else if ahead < lvl.size then { price := lvl.price, size := lvl.size - ahead } :: rest
    else consumeAskPrefix rest (ahead - lvl.size)

def scaleAskBookVec (dScale : Int) : List Int → List ExitWidth.AskLevel → List ExitWidth.AskLevel
  | [], _ => []
  | _, [] => []
  | d :: ds, lvl :: rest =>
    { price := lvl.price, size := (lvl.size * d) / dScale } :: scaleAskBookVec dScale ds rest

end EvoGuardrails

end GalahadCore

end
