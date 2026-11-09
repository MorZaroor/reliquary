import type { RateMode } from "./types.js";

export interface RatePolicy {
  hits: number;
  windowMs: number;
  penaltyMs: number;
}

export function parseRateHeader(value: string | null | undefined): RatePolicy | null {
  return parseRateRules(value)[0] ?? null;
}

/** Trade sends several buckets in one header, like "5:10:60,15:60:120". */
export function parseRateRules(value: string | null | undefined): RatePolicy[] {
  if (!value) return [];
  const rules: RatePolicy[] = [];
  for (const part of value.split(",")) {
    const [hits, windowSec, penaltySec] = part.split(":").map((piece) => Number(piece));
    if (!hits || !windowSec || Number.isNaN(penaltySec)) continue;
    rules.push({ hits, windowMs: windowSec * 1000, penaltyMs: penaltySec * 1000 });
  }
  return rules;
}

export function budgetFor(policy: RatePolicy, mode: RateMode): number {
  if (mode === "custom") return policy.hits;
  return Math.max(1, Math.floor(policy.hits * 0.5));
}

export function nextDelayMs(
  now: number,
  stamps: number[],
  policy: RatePolicy | RatePolicy[],
  mode: RateMode,
  customDelayMs: number,
): number {
  const floorDelay = mode === "custom" ? Math.max(0, customDelayMs) : mode === "conservative" ? 8000 : 5000;
  const rules = Array.isArray(policy) ? policy : [policy];
  let wait = floorDelay;
  for (const rule of rules) {
    const recent = stamps.filter((stamp) => now - stamp < rule.windowMs);
    if (recent.length < budgetFor(rule, mode)) continue;
    const oldest = recent[0] ?? now;
    wait = Math.max(wait, rule.windowMs - (now - oldest) + 250);
  }
  return wait;
}

export class RateLimiter {
  private stamps: number[] = [];
  private penaltyUntil = 0;
  private waiter: ((proceed: boolean) => void) | null = null;
  onWait: ((ms: number) => void) | null = null;
  /** Stay under both the short burst and the 60-second bucket that locks for 120s. */
  rules: RatePolicy[] = [
    { hits: 4, windowMs: 12_000, penaltyMs: 60_000 },
    { hits: 8, windowMs: 60_000, penaltyMs: 120_000 },
  ];

  constructor(
    private mode: RateMode,
    private customDelayMs: number,
    private now: () => number = () => Date.now(),
  ) {}

  configure(mode: RateMode, customDelayMs: number): void {
    this.mode = mode;
    this.customDelayMs = customDelayMs;
  }

  noteHeaders(headers: { get(name: string): string | null }): void {
    const rules = parseRateRules(
      headers.get("x-rate-limit-account") ?? headers.get("x-rate-limit-ip") ?? headers.get("x-rate-limit-client"),
    );
    if (rules.length) this.rules = rules;
    const state = headers.get("x-rate-limit-account-state") ?? headers.get("x-rate-limit-ip-state");
    if (!state) return;
    const now = this.now();
    state.split(",").forEach((part, index) => {
      const [hits, , penaltySec] = part.split(":").map((piece) => Number(piece));
      if (penaltySec > 0) this.penalize(penaltySec * 1000);
      const rule = this.rules[index];
      if (!rule || !hits) return;
      const recent = this.stamps.filter((stamp) => now - stamp < rule.windowMs).length;
      for (let extra = recent; extra < hits; extra += 1) this.stamps.push(now);
    });
  }

  penalize(retryAfterMs: number): void {
    this.penaltyUntil = Math.max(this.penaltyUntil, this.now() + retryAfterMs);
  }

  /** Ends the current pause so Stop does not sit through the trade site's timeout. */
  wake(): void {
    this.waiter?.(false);
  }

  async waitTurn(): Promise<boolean> {
    const now = this.now();
    const penalty = Math.max(0, this.penaltyUntil - now);
    const delay = nextDelayMs(now, this.stamps, this.rules, this.mode, this.customDelayMs);
    const wait = Math.max(penalty, delay);
    if (wait > 0) {
      this.onWait?.(wait);
      const proceed = this.waiter
        ? false
        : await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => {
              this.waiter = null;
              resolve(true);
            }, wait);
            this.waiter = (proceed) => {
              clearTimeout(timer);
              this.waiter = null;
              resolve(proceed);
            };
          });
      if (!proceed) return false;
    }
    this.stamps.push(this.now());
    const longest = this.rules.reduce((window, rule) => Math.max(window, rule.windowMs), 60_000);
    this.stamps = this.stamps.filter((stamp) => this.now() - stamp < longest * 2);
    return true;
  }
}
