import type { TradeQuery } from "./match.js";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlToBytes(token: string): Uint8Array<ArrayBuffer> {
  const padded = token + "=".repeat((4 - (token.length % 4)) % 4);
  const binary = atob(padded.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Same gzip payload the game puts in a trade2 search link. */
export async function encodeTradeQuery(query: TradeQuery["query"]): Promise<string> {
  const stream = new Blob([JSON.stringify(query)]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return bytesToBase64Url(bytes);
}

export async function decodeTradeQuery(token: string): Promise<TradeQuery["query"]> {
  const stream = new Blob([base64UrlToBytes(token)]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text()) as TradeQuery["query"];
}

export async function tradeQueryUrl(league: string, query: TradeQuery["query"]): Promise<string> {
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/${await encodeTradeQuery(query)}`;
}
