export interface Rates {
  chaosPerDivine: number | null;
  chaosPerExalted: number | null;
}

export function equivalents(
  amount: number,
  currency: string,
  rates: Rates,
): { divine: number | null; exalted: number | null; chaos: number | null } {
  const name = currency.toLowerCase();
  let chaos: number | null = null;
  if (name === "chaos" || name === "chaos orb") chaos = amount;
  else if ((name === "divine" || name === "divine orb") && rates.chaosPerDivine) chaos = amount * rates.chaosPerDivine;
  else if ((name === "exalted" || name === "exalted orb") && rates.chaosPerExalted) chaos = amount * rates.chaosPerExalted;
  if (chaos == null) return { divine: null, exalted: null, chaos: null };
  return {
    chaos,
    divine: rates.chaosPerDivine ? chaos / rates.chaosPerDivine : name === "divine" ? amount : null,
    exalted: rates.chaosPerExalted ? chaos / rates.chaosPerExalted : name === "exalted" ? amount : null,
  };
}
