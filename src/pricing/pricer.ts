import type { ItemSnapshot, PriceQuote, ResolvedStrategy } from "../core/types.js";

export interface PriceRequest {
  league: string;
  strategy: ResolvedStrategy;
  authed: boolean;
  signal?: AbortSignal;
  beforeRequest?: () => Promise<void>;
  noteResponse?: (headers: Headers) => void;
}

export interface Pricer {
  price(item: ItemSnapshot, request: PriceRequest): Promise<PriceQuote>;
}

export function fixturePricer(delayMs = 0): Pricer {
  return {
    async price(item, request) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const unit = item.icon === "currency" ? (item.name.includes("Divine") ? 1 : 0.08) : item.lines.length + 1;
      const amount = unit * Math.max(1, item.stackSize);
      const currency = item.icon === "currency" && item.name.includes("Divine") ? "divine" : "exalted";
      const chaos = currency === "divine" ? amount * 200 : amount * 16;
      return {
        priceKey: item.priceKey,
        source: "fixture",
        strategy: request.strategy,
        amount,
        currency,
        unitAmount: unit,
        divine: chaos / 200,
        exalted: chaos / 16,
        chaos,
        confidence: request.strategy === "trade_full" ? "medium" : "high",
        listingCount: 4,
        linesUsed: item.lines.map((line) => line.text),
        linesSkipped: [],
        pricedAt: new Date().toISOString(),
        note: "Sample price for the local vault. Live prices replace this on SteamOS once a trade session exists.",
      };
    },
  };
}
