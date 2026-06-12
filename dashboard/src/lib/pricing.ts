// Cost estimation for llm_call events.
// TRD §2 llm_call payload carries tokens but no cost field; if the tower includes an
// optional `cost_usd` in the payload we use it verbatim, otherwise we estimate from
// this published-rate table (USD per 1M tokens). Documented as a contract note.

const RATES: { match: string; inPerM: number; outPerM: number }[] = [
  { match: "gpt-4o-mini", inPerM: 0.15, outPerM: 0.6 },
  { match: "gpt-4o", inPerM: 2.5, outPerM: 10 },
  { match: "gpt-4.1-mini", inPerM: 0.4, outPerM: 1.6 },
  { match: "gpt-4.1", inPerM: 2, outPerM: 8 },
  { match: "o3-mini", inPerM: 1.1, outPerM: 4.4 },
  { match: "phi", inPerM: 0.13, outPerM: 0.5 },
  { match: "llama", inPerM: 0.25, outPerM: 0.8 },
];

const DEFAULT_RATE = { inPerM: 1, outPerM: 4 };

export function estimateCostUsd(model: string, tokensIn: number, tokensOut: number): number {
  const m = model.toLowerCase();
  const rate = RATES.find((r) => m.includes(r.match)) ?? DEFAULT_RATE;
  return (tokensIn * rate.inPerM + tokensOut * rate.outPerM) / 1_000_000;
}
