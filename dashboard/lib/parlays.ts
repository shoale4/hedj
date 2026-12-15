import { parseCsv } from "./csv";

// paper/parlays.csv is written by scripts/parlay_builder.py and settled by the paper-trade Action
const PARLAYS_URL =
  process.env.PARLAYS_URL ?? "https://raw.githubusercontent.com/shoale4/hedj/main/paper/parlays.csv";

export type Leg = {
  ticker: string;
  title: string;
  gameStart: Date;
  ask: number;
  fair: number;
  why: string;
  result: "" | "yes" | "no";
};

// Real buys placed by the private shoale4/hedj-bets repo (bets.csv). Optional: needs a
// read-only GitHub token for that repo. Without it, placements come from parlays.csv.
const LEDGER_URL = process.env.LEDGER_URL;
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;

async function loadLedger(): Promise<Map<string, { price: number; contracts: number }>> {
  const out = new Map<string, { price: number; contracts: number }>();
  if (!LEDGER_URL) return out;
  const res = await fetch(LEDGER_URL, {
    // LEDGER_URL: https://api.github.com/repos/shoale4/hedj-bets/contents/bets.csv
    headers: {
      Accept: "application/vnd.github.raw",
      ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
    },
    next: { revalidate: 120 },
  });
  if (res.status === 404) return out;   // no real bets yet
  if (!res.ok) throw new Error(`bets.csv returned ${res.status}`);
  for (const r of parseCsv(await res.text())) {
    out.set(r.parlay_id, { price: Number(r.paid_price), contracts: Number(r.contracts) });
  }
  return out;
}

export const MONTHLY_BUDGET = 100;

export type Parlay = {
  id: string;
  kind: "value over" | "long shot" | "parlay" | "big swing";
  builtAt: Date;
  status: "open" | "won" | "lost";
  fair: number;
  estPrice: number;
  maxPrice: number;
  stake: number;
  legs: Leg[];
  /** Set once place_parlays.py bought it */
  placed: { price: number; contracts: number } | null;
  /** Actual profit if placed, otherwise as if bought at the max price; null while open */
  profit: number | null;
};

export async function loadParlays(): Promise<{ parlays: Parlay[]; error?: string }> {
  try {
    const res = await fetch(PARLAYS_URL, { next: { revalidate: 120 } });
    if (res.status === 404) return { parlays: [] };
    if (!res.ok) throw new Error(`parlays.csv returned ${res.status}`);
    const ledger = await loadLedger();
    const byId = new Map<string, Parlay>();
    for (const r of parseCsv(await res.text())) {
      let p = byId.get(r.parlay_id);
      if (!p) {
        const stake = Number(r.stake);
        const maxPrice = Number(r.max_price);
        const status = r.status as Parlay["status"];
        const placed =
          ledger.get(r.parlay_id) ??
          (r.placed_at ? { price: Number(r.paid_price), contracts: Number(r.contracts) } : null);
        const cost = placed ? placed.price * placed.contracts : stake;
        const payout = placed ? placed.contracts : stake / maxPrice;
        p = {
          id: r.parlay_id,
          // Cards before Oct 29 logged parlays as "regular"
          kind: r.kind === "big swing" || r.kind === "long shot" || r.kind === "value over" ? r.kind : "parlay",
          builtAt: new Date(r.built_at),
          status,
          fair: Number(r.parlay_fair),
          estPrice: Number(r.est_price),
          maxPrice,
          stake,
          legs: [],
          placed,
          profit: status === "won" ? payout - cost : status === "lost" ? -cost : null,
        };
        byId.set(p.id, p);
      }
      p.legs.push({
        ticker: r.ticker,
        title: r.title,
        gameStart: new Date(r.game_start),
        ask: Number(r.leg_ask),
        fair: Number(r.leg_fair),
        why: r.why,
        result: r.leg_result as Leg["result"],
      });
    }
    const parlays = [...byId.values()].sort((a, b) => +b.builtAt - +a.builtAt || a.id.localeCompare(b.id));
    return { parlays };
  } catch (e) {
    return { parlays: [], error: e instanceof Error ? e.message : String(e) };
  }
}
