/**
 * Settle-up maths. Everything is in whole cents and done per currency: amounts in different
 * currencies are never added together.
 *
 * EXPENSE_SPLIT (e.g. "60/40") gives each team member's share of the shared costs, in the
 * order they first used the bot. Anyone else who paid has a share of 0, so they are owed it all.
 */

export interface Payment {
  paidBy: string;
  currency: string;
  cents: number;
}

export interface Balance {
  userId: string;
  paid: number;
  share: number;
  /** Positive: is owed money. Negative: owes money. */
  net: number;
}

export interface Transfer {
  from: string;
  to: string;
  cents: number;
}

export interface Settlement {
  currency: string;
  total: number;
  balances: Balance[];
  transfers: Transfer[];
}

/** Splits a total by weights so the parts are whole cents that add up exactly (largest remainder). */
export function splitByWeights(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left--;
  }
  return parts;
}

/** Settles one currency. `people` and `split` line up: people[i] carries split[i]. */
export function settleCurrency(currency: string, payments: Payment[], people: string[], split: number[]): Settlement {
  const mine = payments.filter((p) => p.currency === currency);
  const total = mine.reduce((a, p) => a + p.cents, 0);
  const everyone = [...people];
  for (const p of mine) if (!everyone.includes(p.paidBy)) everyone.push(p.paidBy);
  const weights = everyone.map((_, i) => (i < people.length ? (split[i] ?? 0) : 0));
  const shares = splitByWeights(total, weights);
  const balances = everyone.map((userId, i) => {
    const paid = mine.filter((p) => p.paidBy === userId).reduce((a, p) => a + p.cents, 0);
    return { userId, paid, share: shares[i]!, net: paid - shares[i]! };
  });

  // Greedy: the biggest debtor pays the biggest creditor until everyone is square.
  const transfers: Transfer[] = [];
  const debtors = balances.filter((b) => b.net < 0).map((b) => ({ id: b.userId, left: -b.net }));
  const creditors = balances.filter((b) => b.net > 0).map((b) => ({ id: b.userId, left: b.net }));
  debtors.sort((a, b) => b.left - a.left);
  creditors.sort((a, b) => b.left - a.left);
  let d = 0;
  let c = 0;
  while (d < debtors.length && c < creditors.length) {
    const amount = Math.min(debtors[d]!.left, creditors[c]!.left);
    if (amount > 0) transfers.push({ from: debtors[d]!.id, to: creditors[c]!.id, cents: amount });
    debtors[d]!.left -= amount;
    creditors[c]!.left -= amount;
    if (debtors[d]!.left === 0) d++;
    if (creditors[c]!.left === 0) c++;
  }
  return { currency, total, balances, transfers };
}

export function settleUp(payments: Payment[], people: string[], split: number[]): Settlement[] {
  const currencies = [...new Set(payments.map((p) => p.currency))].sort();
  return currencies.map((cur) => settleCurrency(cur, payments, people, split));
}
