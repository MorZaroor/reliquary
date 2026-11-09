export function tradeLeagueNames(payload: unknown): string[] {
  const result = payload && typeof payload === "object" && Array.isArray((payload as { result?: unknown }).result)
    ? (payload as { result: unknown[] }).result
    : [];
  const names: string[] = [];
  for (const row of result) {
    if (!row || typeof row !== "object") continue;
    const text = (row as { text?: unknown }).text;
    const id = (row as { id?: unknown }).id;
    const name = typeof text === "string" && text ? text : typeof id === "string" ? id : "";
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}
