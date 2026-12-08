import GalahadCore
import Lean

/-!
# Zero-Mathlib Anti-Vacuity Gate (`StructurePropField` + `UnusedPropHyp`)

Enforces:
1. `StructurePropField`: ZERO `structure`/`class` fields reducing under `whnfR`
   to `Prop` (blocking unconstrained proposition/predicate smuggling inside data
   records).
2. `UnusedPropHyp`: ZERO unused explicit `Prop` hypotheses across all theorems
   in `GalahadSpec` and `GalahadCore` (loading `.olean.private` proof terms via
   `importModules (importAll := true)` + `setExporting false` and pruning dead
   lets and single-constructor eliminators).
-/

open Lean Meta Elab Command

namespace GalahadCore.AntiVacuity

private partial def isUnconstrainedPropOrPred (type : Expr) : MetaM Bool := do
  let t ← whnfR type
  match t with
  | .forallE n d b bi =>
    withLocalDecl n bi d fun x => isUnconstrainedPropOrPred (b.instantiate1 x)
  | .sort .zero => return true
  | _ => return false

private def isUnfoldableElimWrapper (env : Environment) (fnName : Name) : Bool :=
  fnName == ``Exists.elim ||
  fnName == ``Nonempty.elim ||
  match getMatcherInfoCore? env fnName with
  | some mi => mi.numAlts == 1
  | none =>
    match fnName with
    | .str pfx s =>
      if s == "casesOn" || s == "recOn" || s == "ndrec" || s == "ndrecOn" then
        match env.find? pfx with
        | some (.inductInfo ival) => ival.ctors.length == 1
        | _ => false
      else
        false
    | _ => false

private def peelUnusedBindersPure? : List Bool → Expr → Option Expr
  | [], body => some body.headBeta
  | wantLam :: rest, e =>
    match wantLam, e.headBeta with
    | true, .lam _ _ body _ =>
      match peelUnusedBindersPure? rest body with
      | none => none
      | some inner =>
        if inner.hasLooseBVar 0 then none else some (inner.lowerLooseBVars 1 1)
    | false, .forallE _ _ body _ =>
      match peelUnusedBindersPure? rest body with
      | none => none
      | some inner =>
        if inner.hasLooseBVar 0 then none else some (inner.lowerLooseBVars 1 1)
    | _, _ => none

private def stripUnusedLamsPure? : Nat → Expr → Option Expr
  | 0, body => some body.headBeta
  | k + 1, e =>
    match e.headBeta with
    | .lam _ _ body _ =>
      match stripUnusedLamsPure? k body with
      | none => none
      | some inner =>
        if inner.hasLooseBVar 0 then none else some (inner.lowerLooseBVars 1 1)
    | _ => none

private def wrapDummyLams : Nat → Expr → Expr
  | 0, body => body
  | k + 1, body =>
    .lam .anonymous (mkConst ``True) (wrapDummyLams k (body.liftLooseBVars 0 1)) .default

private def tryCollapseRecAtAuxDepth?
    (numIdxPlusMajor nfields numExtra : Nat)
    (motivePruned minorPruned : Expr) : List Nat → Option Expr
  | [] => none
  | p :: ps =>
    let binderSpec := List.replicate numIdxPlusMajor true ++ List.replicate p false
    if (peelUnusedBindersPure? binderSpec motivePruned).isSome then
      match stripUnusedLamsPure? (nfields + p) minorPruned with
      | some cleanBody => some (wrapDummyLams (p - numExtra) cleanBody)
      | none => tryCollapseRecAtAuxDepth? numIdxPlusMajor nfields numExtra motivePruned minorPruned ps
    else
      tryCollapseRecAtAuxDepth? numIdxPlusMajor nfields numExtra motivePruned minorPruned ps

private abbrev PruneCache := Std.HashMap ExprStructEq Expr

private partial def pruneDeadLetsAndElimsAux
    (env : Environment) (defaultFuel fuel : Nat) (e : Expr) : StateM PruneCache Expr := do
  if fuel == defaultFuel then
    if let some cached := (← get)[({ val := e } : ExprStructEq)]? then
      return cached
  let res ← compute e
  if fuel == defaultFuel then
    modify fun cache => cache.insert { val := e } res |>.insert { val := res } res
  return res
where
  compute (cur : Expr) : StateM PruneCache Expr := do
    if !cur.isApp then
      match cur with
      | .lam nm ty body bi =>
        return .lam nm
          (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel ty)
          (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel body) bi
      | .forallE nm ty body bi =>
        return .forallE nm
          (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel ty)
          (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel body) bi
      | .letE nm ty val body nonDep =>
        let bodyPruned ← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel body
        if !bodyPruned.hasLooseBVar 0 then
          return bodyPruned.lowerLooseBVars 1 1
        else
          return .letE nm
            (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel ty)
            (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel val)
            bodyPruned nonDep
      | .mdata d b =>
        return .mdata d (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel b)
      | .proj t i s =>
        return .proj t i (← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel s)
      | _ => return cur
    else
      cur.withApp fun fn args => do
        if fn.isConstOf ``Function.const && args.size >= 4 then
          let kept := args[2]!
          let rest := args.extract 4 args.size
          if rest.isEmpty then
            return ← pruneDeadLetsAndElimsAux env defaultFuel fuel kept
          else if fuel > 0 then
            return ← pruneDeadLetsAndElimsAux env defaultFuel (fuel - 1) (mkAppN kept rest)
        let fn' ← pruneDeadLetsAndElimsAux env defaultFuel defaultFuel fn
        let args' ← args.mapM (pruneDeadLetsAndElimsAux env defaultFuel defaultFuel)
        if fn'.isLambda && !args'.isEmpty && fuel > 0 then
          return ← pruneDeadLetsAndElimsAux env defaultFuel (fuel - 1) (fn'.beta args')
        if fuel > 0 then
          if let .const fnName lvls := fn' then
            if isUnfoldableElimWrapper env fnName then
              if let some cinfo := env.find? fnName then
                if cinfo.hasValue then
                  let val := cinfo.instantiateValueLevelParams! lvls
                  return ← pruneDeadLetsAndElimsAux env defaultFuel (fuel - 1) (val.beta args')
            if let some (.recInfo rval) := env.find? fnName then
              if _h : rval.rules.length = 1 then
                if rval.numMotives == 1 then
                  let rule := rval.rules[0]
                  let motiveIdx := rval.numParams
                  let minorIdx := rval.numParams + 1
                  let majorIdx := rval.getMajorIdx
                  if args'.size > majorIdx && minorIdx < args'.size then
                    let numExtra := args'.size - (majorIdx + 1)
                    let motivePruned := args'[motiveIdx]!
                    let minorPruned := args'[minorIdx]!
                    let candidates := [numExtra, numExtra + 1, numExtra + 2, numExtra + 3, numExtra + 4]
                    if let some collapsed := tryCollapseRecAtAuxDepth?
                        (rval.numIndices + 1) rule.nfields numExtra motivePruned minorPruned candidates then
                      return ← pruneDeadLetsAndElimsAux env defaultFuel (fuel - 1) collapsed
        return mkAppN fn' args'

def pruneDeadLetsAndElims (env : Environment) (e : Expr) (unfoldFuel : Nat := 32) : Expr :=
  (pruneDeadLetsAndElimsAux env unfoldFuel unfoldFuel e).run' {}

private def isAutoGenerated (env : Environment) (declName : Name) : Bool :=
  declName.isInternal ||
  isPrivateName declName ||
  isAuxRecursor env declName ||
  isNoConfusion env declName ||
  match declName with
  | .str _ s =>
    s.startsWith "eq_" || s.startsWith "match_" || s.endsWith "_eq_1" ||
    s == "noConfusion" || s == "noConfusionType" || s == "inj" || s == "injEq" ||
    s == "sizeOf_spec" || s == "ctorIdx" || s == "toCtorIdx" || s == "elim"
  | _ => false

def runStructurePropFieldGate (prefixes : List Name) : CommandElabM Unit := do
  let env ← getEnv
  let inScope (name : Name) : Bool :=
    (env.getModuleIdxFor? name).any fun idx =>
      let mod := env.header.moduleNames[idx]!
      prefixes.any (·.isPrefixOf mod)
  let mut violations : Array String := #[]
  for (name, _) in env.constants.toList do
    if inScope name && !isAutoGenerated env name then
      if let some structInfo := getStructureInfo? env name then
        let mut badFields : Array Name := #[]
        for fieldInfo in structInfo.fieldInfo do
          if fieldInfo.subobject?.isNone then
            if let some constInfo := env.find? fieldInfo.projFn then
              let isBad ← liftTermElabM (isUnconstrainedPropOrPred constInfo.type)
              if isBad then
                badFields := badFields.push fieldInfo.fieldName
        if !badFields.isEmpty then
          violations := violations.push s!"{name}: {badFields.toList}"
  if !violations.isEmpty then
    throwError "StructurePropField violations detected: {violations.toList}"

def collectUnusedPropHyps (rootMods : Array Name) (prefixes : List Name) :
    CommandElabM (Array (Name × List String)) := do
  let specs := rootMods.map fun m => ({ module := m, importAll := true } : Import)
  let fullEnv ← Lean.importModules specs {} (loadExts := false)
  let privEnv := fullEnv.setExporting false
  let inScope (name : Name) : Bool :=
    (privEnv.getModuleIdxFor? name).any fun idx =>
      let mod := privEnv.header.moduleNames[idx]!
      prefixes.any (·.isPrefixOf mod)
  let coreCtx : Core.Context := { fileName := "<anti-vacuity>", fileMap := default }
  let mut findings : Array (Name × List String) := #[]
  for (name, cinfo) in privEnv.constants.toList do
    if inScope name && !isAutoGenerated privEnv name then
      if let .thmInfo tval := cinfo then
        let (unusedLabels, _) ← liftIO <| (MetaM.run' do
          let lvls := tval.levelParams.map Level.param
          let ty := cinfo.instantiateTypeLevelParams lvls
          let val := tval.value.instantiateLevelParams tval.levelParams lvls
          forallTelescope ty fun xs concl => do
            let mut propHyps : Array (FVarId × String) := #[]
            for x in xs do
              let xDecl ← x.fvarId!.getDecl
              if xDecl.binderInfo.isExplicit then
                let xType ← inferType x
                if ← isProp xType then
                  let usedInSig ← xs.anyM fun y => do
                    if y == x then return false
                    return (← inferType y).containsFVar x.fvarId!
                  let conclUsed := concl.containsFVar x.fvarId!
                  if !usedInSig && !conclUsed then
                    let lbl := if xDecl.userName.isInternal then "_" else toString xDecl.userName
                    propHyps := propHyps.push (x.fvarId!, lbl)
            if propHyps.isEmpty then return ([] : List String)
            let applied ← Core.betaReduce (mkAppN val xs)
            let pruned := pruneDeadLetsAndElims privEnv applied
            let unused := propHyps.filter fun (fid, _) => !pruned.containsFVar fid
            return unused.map Prod.snd |>.toList
        ).toIO coreCtx { env := privEnv }
        if !unusedLabels.isEmpty then
          findings := findings.push (name, unusedLabels)
  return findings

end GalahadCore.AntiVacuity

-- Reject every finding in the Galahad suite.
run_cmd do
  GalahadCore.AntiVacuity.runStructurePropFieldGate [`GalahadSpec, `GalahadCore]
  let findings ← GalahadCore.AntiVacuity.collectUnusedPropHyps #[`GalahadSpec, `GalahadCore] [`GalahadSpec, `GalahadCore]
  if !findings.isEmpty then
    throwError "Unexpected UnusedPropHyp violations: {findings.toList}"

-- Constructive non-vacuity witnesses for all 6 Short-parity theorems, proving
-- every theorem's hypotheses are simultaneously satisfiable on concrete inputs.
section ShortParityNonVacuityWitnesses

open GalahadCore

private def sampleAskBook : List ExitWidth.AskLevel :=
  [{ price := 105, size := 10 }, { price := 110, size := 10 }]

private theorem sampleAskBook_sorted : ExitWidth.SortedAsks sampleAskBook :=
  ExitWidth.SortedAsks.cons (by decide) (ExitWidth.SortedAsks.single _)

private theorem sampleAskBook_nonneg : ∀ l ∈ sampleAskBook, 0 ≤ l.price ∧ 0 ≤ l.size := by
  intro l hl
  simp only [sampleAskBook, List.mem_cons, List.not_mem_nil, or_false] at hl
  rcases hl with rfl | rfl <;> decide

private theorem sampleAskBook_ge_bench : ∀ l ∈ sampleAskBook, 100 ≤ l.price ∧ 0 ≤ l.size := by
  intro l hl
  simp only [sampleAskBook, List.mem_cons, List.not_mem_nil, or_false] at hl
  rcases hl with rfl | rfl <;> decide

example : ExitWidth.walkAskSlippage 100 sampleAskBook 4 ≤ ExitWidth.walkAskSlippage 100 sampleAskBook 8 :=
  ExitWidth.sorted_ask_walk_nondecreasing_slippage 100 sampleAskBook 4 8
    sampleAskBook_ge_bench (by omega) (by omega)

example :
    ExitWidth.walkAskFilled (ExitWidth.scaleAskBook 5 10 sampleAskBook) 6 ≤
      ExitWidth.walkAskFilled (ExitWidth.scaleAskBook 10 10 sampleAskBook) 6 ∧
    (ExitWidth.walkAskFilled (ExitWidth.scaleAskBook 5 10 sampleAskBook) 6 = 6 →
      ExitWidth.walkAskCost (ExitWidth.scaleAskBook 10 10 sampleAskBook) 6 ≤
        ExitWidth.walkAskCost (ExitWidth.scaleAskBook 5 10 sampleAskBook) 6) :=
  ExitWidth.ask_depth_retention_cost_monotone sampleAskBook 5 10 10 6
    sampleAskBook_sorted sampleAskBook_nonneg (by omega) (by omega) (by omega) (by omega)

example :
    ExitWidth.walkAskFilled (ExitWidth.scaleAskBook 10 10 sampleAskBook) 6 = 6 ∧
    300 ≤ ExitWidth.postReductionShortEquity 500 104 100 10 6
      (ExitWidth.scaleAskBook 10 10 sampleAskBook) :=
  ExitWidth.worst_ask_depth_headroom_dominates sampleAskBook 500 104 100 10 6 300 5 10 10
    sampleAskBook_sorted sampleAskBook_nonneg (by omega) (by omega) (by omega) (by omega)
    (by decide) (by decide)

example :
    let trueBook := EvoGuardrails.consumeAskPrefix (EvoGuardrails.scaleAskBookVec 10 [8, 10] sampleAskBook) 1
    ExitWidth.walkAskFilled trueBook 6 = 6 ∧
    300 ≤ ExitWidth.postReductionShortEquity 500 104 100 10 6 trueBook :=
  EvoGuardrails.spoof_and_crowd_short_exit_width_dominance
    sampleAskBook [5, 5] [8, 10] 500 104 100 10 6 300 1 2 10
    sampleAskBook_sorted sampleAskBook_nonneg (by omega)
    (EvoGuardrails.RetentionDominates.cons (by omega) (by omega)
      (EvoGuardrails.RetentionDominates.cons (by omega) (by omega)
        EvoGuardrails.RetentionDominates.nil))
    (by omega) (by omega) (by omega) (by decide) (by decide)

example : RangeWeld.yesPayoff 100 109 = 1 :=
  EvoGuardrails.short_funding_adjusted_ceiling_eliminates_death_zone
    1 100 20 1 10 1 2 110 109 1 100
    (by omega) (by omega) (by omega) (by omega) (by omega) (by omega) (by omega)

example :
    ∃ (sWick sTerm : Int),
      0 < sWick ∧ 0 < sTerm ∧
      10 * (20 + 1 * (100 - sWick)) ≤ 1 * 1 * sWick ∧
      RangeWeld.yesPayoff 110 sTerm = 0 ∧
      20 < 20 + 5 - 10 * RangeWeld.yesPayoff 110 sTerm :=
  EvoGuardrails.impossibility_short_upside_wick_static_european_double_loss
    1 100 20 1 10 110 10 5
    (by omega) (by omega) (by omega) (by omega) (by omega) (by omega)

end ShortParityNonVacuityWitnesses
