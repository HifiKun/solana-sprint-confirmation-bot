// Quick parameter sweep on the dev window. Usage:
//   node tools/sweep.ts <kit dir>
import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from './sim.ts';

const kit = process.argv[2];
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('pilot-pumpfun-replay', 'dev', ds.sha256));
const sol = (x: bigint) => Number(x) / 1e9;

const combos: Array<[string, Partial<Params>]> = [
  ['base', {}],
  ['hold1.5+trail5', { alphaMinHoldNum: 15, trailingBps: 500 }],
  ['hold1.5+trail5+stop5', { alphaMinHoldNum: 15, trailingBps: 500, stopLossBps: -500 }],
  ['hold1.5+trail5+trades15', { alphaMinHoldNum: 15, trailingBps: 500, alphaMinTrades: 15 }],
  ['hold1.5+trail5+filler20', { alphaMinHoldNum: 15, trailingBps: 500, fillerStakeLamports: 20_000_000n }],
  ['hold1.5+trail5+alpha150', { alphaMinHoldNum: 15, trailingBps: 500, alphaStakeLamports: 150_000_000n }],
];

for (const [name, over] of combos) {
  const params = { ...DEFAULT_PARAMS, ...over };
  const r = simulate(ds, hello, createStrategy(params));
  console.log(
    `${name.padEnd(22)} net ${sol(r.netPnl).toFixed(4)}  trips ${r.trips.length}  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}`,
  );
}
