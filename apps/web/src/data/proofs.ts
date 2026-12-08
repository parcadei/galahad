/**
 * Plain-language lines for the Lean audit receipt. The receipt (live `/api/lean-receipt`, else the bundled
 * `/lean_audit_receipt.json`) decides WHICH theorems exist and whether each verified; this file only says what
 * each one means in consumer words. Theorems without a line here still render, using their own summary.
 */
export const PROOF_GROUPS: Record<string, { plain: string; feature: string }> = {
  ExitWidth: { plain: 'You can always get out', feature: 'Exit Safety' },
  SigmoidSolvency: { plain: 'No bad debt when markets settle', feature: 'Crash Replay · Glidepath' },
  Holonomy: { plain: 'Odds that add up', feature: "Odds that don't add up" },
  PmAmmKelly: { plain: 'Fair sizing and fees', feature: 'Recommended stake · $PREDICT pools' },
  RangeWeld: { plain: 'Range bets priced fairly', feature: 'Range Band' },
  ProofOfClose: { plain: 'Settles on the real close', feature: 'Proof of Close' },
  EvoGuardrails: { plain: "Attacks that don't pay, and limits stated plainly", feature: 'Guardrails' },
};

export const PROOF_PLAIN: Record<string, string> = {
  range_weld_payoff_identity: 'Two simple bets combine into an exact range bet.',
  farkas_dual_infeasibility_sound: 'When no portfolio can meet your floor, Galahad can prove it.',
  range_weld_dominates_cash: 'A welded range bet costs less than cash and never pays less.',
  range_weld_dominates_separate_legs: 'One welded range beats buying the two legs separately.',
  long_mtm_telescopes: 'Your live mark adds up exactly to what settlement pays.',
  naive_binary_perp_long_shortfall: 'A leveraged long left open into a 0 outcome always leaves bad debt.',
  naive_binary_perp_short_shortfall: 'A leveraged short left open into a 1 outcome always leaves bad debt.',
  galahad_leverage_glidepath_hits_one: 'Leverage steps down to 1× by expiry and never back up.',
  galahad_terminal_bad_debt_zero: 'At 1× spot, bad debt is zero whichever way the market settles.',
  bregman_reserve_inductive_nonneg: "The pool's reserve never goes negative, settlement after settlement.",
  coherent_ladder_coboundary_zero: 'Fair odds on a price ladder show zero mismatch.',
  coherent_exclusion_coboundary_zero: 'Fair odds on either-or outcomes show zero mismatch.',
  coherent_partition_coboundary_zero: 'Fair odds across every outcome add up to 100%.',
  dutch_book_certifies_incoherence: 'If a sure-profit trade exists, the odds are provably off.',
  borromean_three_way_obstruction: 'Three markets can look fair in pairs and still be off together.',
  istl_yes_sound: 'A YES settlement means every price sample really cleared the line.',
  istl_no_sound: 'A NO settlement means at least one real sample missed the line.',
  istl_widening_never_flips: 'Extra caution can delay a verdict but never flip it.',
  istl_missing_sample_never_yes: 'Missing price data can never settle a market YES.',
  sorted_bid_walk_nondecreasing_slippage: 'Selling deeper into the book never makes slippage smaller.',
  depth_retention_proceeds_monotone: 'More depth in the book always means more money back on exit.',
  worst_depth_headroom_dominates: 'If your exit works at the thinnest book, it works at every thicker one.',
  sorted_ask_walk_nondecreasing_slippage: 'Buying back deeper into the ask book never makes short-exit slippage smaller.',
  ask_depth_retention_cost_monotone: 'More ask depth always fills at least as much and never costs more to close a short.',
  worst_ask_depth_headroom_dominates: 'If your short exit works at the thinnest ask book, it works at every thicker one.',
  kelly_jensen_discrete_concave: 'Betting your real belief beats spreading bets across guesses.',
  meister_kl_growth_lower_bound: 'The bigger your edge over the market, the more growth you can bank.',
  pmamm_dao_fee_preserves_lp_reserve: 'Creator and DAO fees never come out of the liquidity pool.',
  nezlobin_tassy_slot_scaling_monotone: 'Faster blocks mean less value leaked to fast traders.',
  solana_400ms_lt_eth_12s_lvr_witness: "Solana's 400 ms blocks leak less value than Ethereum's 12 s blocks.",
  wash_sybil_ev_strictly_neg: 'Trading with yourself across fake accounts to farm rebates always loses money.',
  jit_dwell_snapshot_zero_capture: 'Liquidity parked just before a reward snapshot earns none of the LP rebate.',
  funding_adjusted_strike_eliminates_death_zone: 'Set high enough for funding costs, the Shield floor pays before the position can be closed.',
  spoof_and_crowd_exit_width_dominance: 'If your exit works with a spoofed, crowded book, it works with the real one.',
  usdc_sandwich_negative_ev: 'Sandwiching your USDC swap inside the slippage limit always loses the attacker money.',
  trimmed_istl_byzantine_close_sound: 'A few bad oracle prices can never flip a settlement once outliers are trimmed.',
  impossibility_wick_rebound_static_european_double_loss: 'A shield that only pays at expiry cannot stop a brief wick closing you out first. A stated limit, not a guarantee.',
  impossibility_adl_solvency_fairness_wall: 'When a pool is short, no rule keeps it solvent without cutting some winner. Galahad avoids the shortfall instead.',
  spoof_and_crowd_short_exit_width_dominance: 'If your short exit works with a spoofed, crowded ask book, it works with the real one.',
  short_funding_adjusted_ceiling_eliminates_death_zone: 'Set low enough for funding costs, the Squeeze Shield ceiling pays before a short can be closed.',
  impossibility_short_upside_wick_static_european_double_loss: 'A ceiling shield that only pays at expiry cannot stop a brief upward spike closing a short first. A stated limit, not a guarantee.',
};

/** "GalahadCore.ExitWidth" → "ExitWidth" */
export const moduleKey = (module: string) => module.split('.').pop() ?? module;
