import GalahadCore
import FrozenSpecs
import Lean

-- 1. Compile-time definitional type equality against immutable FrozenSpecs.
-- Any silent statement drift or weakening fails elaboration immediately.

-- Module 1: GalahadCore.RangeWeld
example : FrozenSpecs.range_weld_payoff_identity_spec :=
  @GalahadCore.RangeWeld.range_weld_payoff_identity
example : FrozenSpecs.farkas_dual_infeasibility_sound_spec :=
  @GalahadCore.RangeWeld.farkas_dual_infeasibility_sound
example : FrozenSpecs.range_weld_dominates_cash_spec :=
  @GalahadCore.RangeWeld.range_weld_dominates_cash
example : FrozenSpecs.range_weld_dominates_separate_legs_spec :=
  @GalahadCore.RangeWeld.range_weld_dominates_separate_legs

-- Module 2: GalahadCore.SigmoidSolvency
example : FrozenSpecs.long_mtm_telescopes_spec :=
  @GalahadCore.SigmoidSolvency.long_mtm_telescopes
example : FrozenSpecs.naive_binary_perp_long_shortfall_spec :=
  @GalahadCore.SigmoidSolvency.naive_binary_perp_long_shortfall
example : FrozenSpecs.naive_binary_perp_short_shortfall_spec :=
  @GalahadCore.SigmoidSolvency.naive_binary_perp_short_shortfall
example : FrozenSpecs.galahad_leverage_glidepath_hits_one_spec :=
  @GalahadCore.SigmoidSolvency.galahad_leverage_glidepath_hits_one
example : FrozenSpecs.galahad_terminal_bad_debt_zero_spec :=
  @GalahadCore.SigmoidSolvency.galahad_terminal_bad_debt_zero
example : FrozenSpecs.bregman_reserve_inductive_nonneg_spec :=
  @GalahadCore.SigmoidSolvency.bregman_reserve_inductive_nonneg

-- Module 3: GalahadCore.Holonomy
example : FrozenSpecs.coherent_ladder_coboundary_zero_spec :=
  @GalahadCore.Holonomy.coherent_ladder_coboundary_zero
example : FrozenSpecs.coherent_exclusion_coboundary_zero_spec :=
  @GalahadCore.Holonomy.coherent_exclusion_coboundary_zero
example : FrozenSpecs.coherent_partition_coboundary_zero_spec :=
  @GalahadCore.Holonomy.coherent_partition_coboundary_zero
example : FrozenSpecs.dutch_book_certifies_incoherence_spec :=
  @GalahadCore.Holonomy.dutch_book_certifies_incoherence
example : FrozenSpecs.borromean_three_way_obstruction_spec :=
  @GalahadCore.Holonomy.borromean_three_way_obstruction

-- Module 4: GalahadCore.ProofOfClose
example : FrozenSpecs.istl_yes_sound_spec :=
  @GalahadCore.ProofOfClose.istl_yes_sound
example : FrozenSpecs.istl_no_sound_spec :=
  @GalahadCore.ProofOfClose.istl_no_sound
example : FrozenSpecs.istl_widening_never_flips_spec :=
  @GalahadCore.ProofOfClose.istl_widening_never_flips
example : FrozenSpecs.istl_missing_sample_never_yes_spec :=
  @GalahadCore.ProofOfClose.istl_missing_sample_never_yes

-- Module 5: GalahadCore.ExitWidth
example : FrozenSpecs.sorted_bid_walk_nondecreasing_slippage_spec :=
  @GalahadCore.ExitWidth.sorted_bid_walk_nondecreasing_slippage
example : FrozenSpecs.depth_retention_proceeds_monotone_spec :=
  @GalahadCore.ExitWidth.depth_retention_proceeds_monotone
example : FrozenSpecs.worst_depth_headroom_dominates_spec :=
  @GalahadCore.ExitWidth.worst_depth_headroom_dominates
example : FrozenSpecs.sorted_ask_walk_nondecreasing_slippage_spec :=
  @GalahadCore.ExitWidth.sorted_ask_walk_nondecreasing_slippage
example : FrozenSpecs.ask_depth_retention_cost_monotone_spec :=
  @GalahadCore.ExitWidth.ask_depth_retention_cost_monotone
example : FrozenSpecs.worst_ask_depth_headroom_dominates_spec :=
  @GalahadCore.ExitWidth.worst_ask_depth_headroom_dominates

-- Module 6: GalahadCore.PmAmmKelly
example : FrozenSpecs.kelly_jensen_discrete_concave_spec :=
  @GalahadCore.PmAmmKelly.kelly_jensen_discrete_concave
example : FrozenSpecs.meister_kl_growth_lower_bound_spec :=
  @GalahadCore.PmAmmKelly.meister_kl_growth_lower_bound
example : FrozenSpecs.pmamm_dao_fee_preserves_lp_reserve_spec :=
  @GalahadCore.PmAmmKelly.pmamm_dao_fee_preserves_lp_reserve
example : FrozenSpecs.nezlobin_tassy_slot_scaling_monotone_spec :=
  @GalahadCore.PmAmmKelly.nezlobin_tassy_slot_scaling_monotone
example : FrozenSpecs.solana_400ms_lt_eth_12s_lvr_witness_spec :=
  @GalahadCore.PmAmmKelly.solana_400ms_lt_eth_12s_lvr_witness

-- Module 7: GalahadCore.EvoGuardrails
example : FrozenSpecs.wash_sybil_ev_strictly_neg_spec :=
  @GalahadCore.EvoGuardrails.wash_sybil_ev_strictly_neg
example : FrozenSpecs.jit_dwell_snapshot_zero_capture_spec :=
  @GalahadCore.EvoGuardrails.jit_dwell_snapshot_zero_capture
example : FrozenSpecs.funding_adjusted_strike_eliminates_death_zone_spec :=
  @GalahadCore.EvoGuardrails.funding_adjusted_strike_eliminates_death_zone
example : FrozenSpecs.spoof_and_crowd_exit_width_dominance_spec :=
  @GalahadCore.EvoGuardrails.spoof_and_crowd_exit_width_dominance
example : FrozenSpecs.usdc_sandwich_negative_ev_spec :=
  @GalahadCore.EvoGuardrails.usdc_sandwich_negative_ev
example : FrozenSpecs.trimmed_istl_byzantine_close_sound_spec :=
  @GalahadCore.EvoGuardrails.trimmed_istl_byzantine_close_sound
example : FrozenSpecs.impossibility_wick_rebound_static_european_double_loss_spec :=
  @GalahadCore.EvoGuardrails.impossibility_wick_rebound_static_european_double_loss
example : FrozenSpecs.impossibility_adl_solvency_fairness_wall_spec :=
  @GalahadCore.EvoGuardrails.impossibility_adl_solvency_fairness_wall
example : FrozenSpecs.spoof_and_crowd_short_exit_width_dominance_spec :=
  @GalahadCore.EvoGuardrails.spoof_and_crowd_short_exit_width_dominance
example : FrozenSpecs.short_funding_adjusted_ceiling_eliminates_death_zone_spec :=
  @GalahadCore.EvoGuardrails.short_funding_adjusted_ceiling_eliminates_death_zone
example : FrozenSpecs.impossibility_short_upside_wick_static_european_double_loss_spec :=
  @GalahadCore.EvoGuardrails.impossibility_short_upside_wick_static_european_double_loss

-- 2. Exhaustive `#print axioms` audit + programmatic `Lean.collectAxioms` gate
-- rejecting any custom axiom, `sorryAx`, `Lean.ofReduceBool`, `Lean.trustCompiler`,
-- or Lean 4.34 synthesized `._native.native_decide.ax*` axioms.
-- Keep `Lean` unopened so `#print axioms` preserves canonical `Lean.*` axiom names.
open Lean.Elab.Command in
run_cmd do
  let env ← Lean.getEnv
  let isSuiteModule (name : Lean.Name) : Bool :=
    (env.getModuleIdxFor? name).any fun idx =>
      let mod := env.header.moduleNames[idx]!
      (`GalahadCore).isPrefixOf mod || (`GalahadSpec).isPrefixOf mod
  let allowed : Lean.NameSet :=
    [``propext, ``Classical.choice, ``Quot.sound].foldl (·.insert ·) {}
  let mut violations : Array String := #[]
  for (name, info) in env.constants.toList do
    if isSuiteModule name then
      match info with
      | .thmInfo _ =>
        if !Lean.isPrivateName name then
          elabCommand (← `(#print axioms $(Lean.mkIdent name)))
          let axioms ← Lean.collectAxioms name
          let bad := axioms.filter fun ax => !allowed.contains ax
          if !bad.isEmpty then
            violations := violations.push s!"{name}: {bad.toList}"
      | .axiomInfo _ => throwError "Certificate module declares a custom axiom: {name}"
      | _ => pure ()
  if !violations.isEmpty then
    throwError "Disallowed axioms detected: {violations.toList}"
