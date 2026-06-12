"""Cost meter price table (USD per 1M tokens; published GitHub Models / OpenAI rates).

llm_call events may carry an explicit payload.cost_usd — used verbatim. Otherwise the
tower computes the cost here and ENRICHES the stored + broadcast event (contract note:
the dashboard uses the same table client-side).
"""

RATES = [  # (substring match on model id, $/M in, $/M out)
    ("gpt-4o-mini", 0.15, 0.60),
    ("gpt-4o", 2.50, 10.00),
    ("gpt-4.1-mini", 0.40, 1.60),
    ("gpt-4.1", 2.00, 8.00),
    ("o3-mini", 1.10, 4.40),
    ("phi", 0.13, 0.50),
    ("llama", 0.25, 0.80),
]
DEFAULT_RATE = (1.0, 4.0)


def estimate_cost_usd(model: str, tokens_in, tokens_out) -> float:
    m = (model or "").lower()
    in_per_m, out_per_m = next(((i, o) for s, i, o in RATES if s in m), DEFAULT_RATE)
    try:
        cost = (float(tokens_in or 0) * in_per_m + float(tokens_out or 0) * out_per_m) / 1_000_000
    except (TypeError, ValueError):
        cost = 0.0
    return round(cost, 8)
