"""Run with the package-local SciPy interpreter after building math-core."""
import itertools
import json
import subprocess
from pathlib import Path

import numpy as np
from scipy.optimize import linprog, minimize
from scipy.special import ndtri

ROOT = Path(__file__).resolve().parents[1]
rng = np.random.default_rng(3819)


def node(expression, inputs):
    program = f"""
      import * as core from './dist/math-core/src/index.js';
      import {{readFileSync}} from 'node:fs';
      const data=JSON.parse(readFileSync(0,'utf8'));
      console.log(JSON.stringify({expression}));
    """
    output = subprocess.check_output(['node', '--input-type=module', '-e', program],
                                     cwd=ROOT, input=json.dumps(inputs), text=True)
    return json.loads(output)


p = np.unique(np.r_[np.geomspace(1e-12, .49, 2000), 1-np.geomspace(1e-12, .49, 2000), .5])
values = np.array(node('data.map(p=>[core.invPhi(p),core.Phi(core.invPhi(p))])', p.tolist()))
normal_err = np.max(abs(values[:, 0]-ndtri(p)))
cdf_err = np.max(abs(values[:, 1]-p))
assert normal_err < 1e-14 and cdf_err < 1e-13, (normal_err, cdf_err)

grid = np.linspace(0, 3, 31)
lp_err = 0
for case in range(20):
    law = rng.dirichlet(np.ones(31))
    spot = float(grid @ law)
    strikes = rng.uniform(.1, 2.9, 6)
    calls = np.maximum(grid-strikes[:, None], 0)
    mids = calls @ law
    widths = rng.uniform(.001, .04, 6)
    quotes = [dict(payoff=row.tolist(), bid=m-w, ask=m+w)
              for row, m, w in zip(calls, mids, widths)]
    if case % 5 == 0:
        quotes[1]['bid'] = quotes[1]['ask'] + .01
    strike = float(rng.choice(grid))
    result = node('core.solveBamot(...data)', [grid.tolist(), spot, quotes, strike, .5])
    A = np.array([v for row in calls for v in (row, -row)])
    b = np.array([v for q in quotes for v in (q['ask'], -q['bid'])])
    obj = (grid >= strike).astype(float)
    eq = np.array([np.ones(31), grid])
    minimum = linprog(obj, A, b, eq, [1,spot])
    assert minimum.success == result['feasible']
    if minimum.success:
        maximum = linprog(-obj, A, b, eq, [1,spot])
        lp_err = max(lp_err, abs(minimum.fun-result['pMin']),abs(-maximum.fun-result['pMax']))
        hedge = result['dualConstantLambda0'] + result['dualSuperhedgeDelta']*grid + np.array(result['dualQuotePositions']) @ calls
        if result['direction'] == 'buy_yes_short_perp':
            assert np.max(hedge-obj) < 1e-8
        else:
            assert np.min(hedge-obj) > -1e-8
    else:
        cert = np.array(result['infeasibilityCertificate'])
        full_a = np.vstack([eq[0], -eq[0], eq[1], -eq[1], A])
        assert cert.min() >= -1e-10 and (cert @ full_a).min() >= -1e-9
        assert cert @ np.r_[1,-1,spot,-spot,b] < -1e-9
assert lp_err < 1e-8

growth_err = allocation_err = 0
for n in (10, 12):
    market = rng.uniform(.4,.65,n)
    belief = market+rng.uniform(-.01,.025,n)
    worlds = np.array(list(itertools.product((0,1), repeat=n)))
    masses = np.prod(np.where(worlds, belief, 1-belief), axis=1)
    returns = worlds/market-1
    legs = [dict(marketProb=p, beliefProb=q) for p,q in zip(market,belief)]
    sol = node('core.optimizeIndependentKelly(data,.15)', legs)
    weights = np.array(sol['fractions'])
    def objective(w):
        wealth = 1+returns@w
        return -(masses@np.log(wealth)), -(masses/wealth)@returns
    opt = minimize(objective,np.zeros(n),jac=True,bounds=[(0,.85)]*n,
                   constraints=[dict(type='ineq',fun=lambda w: .85-w.sum())],
                   method='SLSQP',options=dict(ftol=1e-14))
    assert opt.success
    growth_err=max(growth_err,abs(sol['growth']+objective(weights)[0]))
    allocation_err=max(allocation_err,np.max(abs(weights-opt.x)))
assert growth_err<1e-9 and allocation_err<1e-5
print(f'20 LPs max error {lp_err:.3g}; inverse {normal_err:.3g}; round trip {cdf_err:.3g}; '
      f'Kelly 10/12 legs growth {growth_err:.3g}, allocations {allocation_err:.3g}')

# Recompute every LMSR payout independently: do not trust the TS minimum.
for k in (3, 10, 12):
    prices = [.41]*k
    result = node('core.projectLmsr(data,core.admissibleWorlds(data.length,w=>w.reduce((s,v)=>s+v,0)===1),2,.001)', prices)
    theta = np.log(np.array(prices)/(1-np.array(prices)))*2
    trade = np.array(result['deltaQ'])
    cost = 2*np.sum(np.logaddexp(0,(theta+trade)/2)-np.logaddexp(0,theta/2))
    payoffs = [np.dot(world,trade)-cost-.001 for world in itertools.product((0,1),repeat=k) if sum(world)==1]
    assert min(payoffs)>0 and abs(min(payoffs)-result['minPayoff'])<1e-10

# No conversion can be executed when all L2 liquidity disappears before the jump.
# This is a counterexample to a universal zero-debt guarantee, not a glidepath proof.
starts=rng.uniform(.05,.95,1000)
paths=[[1,5/p,p,0] for p in starts]
debts=node('data.map(path=>core.terminalBadDebt(...path))',paths)
assert np.max(np.abs(np.array(debts)-4)) < 1e-14
swaps=node("""data.map(p=>{
  const a=core.quoteSwap(p,10,1),b=core.quoteSwap(a.nextPrice,10,-1);
  return [b.nextPrice-p,a.curveUsdc+b.curveUsdc,a.traderCostUsdc+b.traderCostUsdc-a.externalFeeUsdc-b.externalFeeUsdc];
})""",starts.tolist())
print(f'Exhaustive projection payoffs positive on tested cycles; 1000 unfilled 5x jump losses = 4 USDC per 1 USDC equity; '
      f'swap max round-trip residual {np.max(np.abs(swaps)):.3g}')
assert np.max(np.abs(swaps)) < 1e-13

# Enumerate the original near-full failure and a heterogeneous 12-leg portfolio.
stress_err = gradient_err = 0
for market, belief, weights in [
    (np.array([.5]), np.array([.995]), np.array([.99])),
    (rng.uniform(.05, .95, 12), rng.uniform(.1, .9, 12), .99*rng.dirichlet(np.ones(12))),
]:
    legs = [dict(marketProb=p, beliefProb=q) for p, q in zip(market, belief)]
    result = node('core.independentKellyGrowth(...data)', [legs, weights.tolist()])
    worlds = np.array(list(itertools.product((0, 1), repeat=len(legs))))
    masses = np.prod(np.where(worlds, belief, 1-belief), axis=1)
    returns = worlds/market-1
    wealth = 1+returns@weights
    stress_err = max(stress_err, abs(result['growth']-masses@np.log(wealth)))
    gradient_err = max(gradient_err, np.max(abs(result['gradient']-(masses/wealth)@returns)))
assert max(stress_err, gradient_err) < 1e-10, (stress_err, gradient_err)
print(f'99%-invested Kelly vs enumeration: growth {stress_err:.3g}, gradient {gradient_err:.3g}')

# Random pre-resolution marks, signs, quantities, collateral and binary settlements.
positions = [dict(entry=p, settlement=int(rng.integers(2)), signedQty=rng.uniform(-50, 50),
                  collateral=rng.uniform(.1, 10)) for p in starts]
rows = node("""data.map(position=>{
  const spot=core.postGlidepathExpiryResolution(position);
  const jump=core.jumpBeforeFill(position,{capacities:[3,8],previous:[0,0],subgradient:[0,0],eta:1});
  return [spot.sigmoidTerminalBadDebt,spot.steps[1].sigmoidEquity,spot.steps[0].sigmoidLeverageCap,
          jump.sigmoidTerminalBadDebt,jump.uncoveredEndpointShortfall];
})""", positions)
for pos, (spot_debt, equity, cap, jump_debt, worst) in zip(positions, rows):
    q, p, c, outcome = (pos[k] for k in ('signedQty', 'entry', 'collateral', 'settlement'))
    held_price, held_outcome = (p, outcome) if q >= 0 else (1-p, 1-outcome)
    filled = min(abs(q), c/held_price)
    assert spot_debt == 0 and cap == 1
    assert abs(equity-(c+filled*(held_outcome-held_price))) < 1e-12
    assert abs(jump_debt-max(0, q*(p-outcome)-c)) < 1e-12
    assert abs(worst-max(0, abs(q)*held_price-c)) < 1e-12
print('1000 randomized expiry resolutions: zero post-fill debt; all pre-fill shortfalls matched')
