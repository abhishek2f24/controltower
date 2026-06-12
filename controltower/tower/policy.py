"""Policy engine (TRD §4 step 1 / §5 YAML schema).

default.yaml:
    run_budget_usd: 2.0
    agents:
      procurement:
        allow: [web_search, ...]
        approval: [{tool: create_purchase_order, max_amount_inr: 800000}]
        deny: [wire_transfer, send_file]
      "*":
        deny: [wire_transfer]

Lookup semantics: deny lists are the UNION of the agent's and "*"'s deny lists;
allow/approval come from the agent section, falling back to "*".
"""
import yaml

# Sensitive-by-default tools (TRD §4).
SENSITIVE_TOOLS = {"create_purchase_order", "wire_transfer", "send_email", "send_file"}


def is_sensitive(tool: str) -> bool:
    return tool in SENSITIVE_TOOLS or tool.startswith("delete_")


class Policy:
    def __init__(self, doc: dict):
        self.doc = doc or {}
        self.run_budget_usd = float(self.doc.get("run_budget_usd", 2.0))
        self.agents = self.doc.get("agents", {}) or {}

    @classmethod
    def load(cls, path: str) -> "Policy":
        with open(path, "r", encoding="utf-8") as f:
            return cls(yaml.safe_load(f))

    def _section(self, agent: str) -> dict:
        return self.agents.get(agent) or {}

    def lookup(self, agent: str, tool: str) -> tuple[str, dict]:
        """Returns (status, constraints) — status in {deny, approval, allow, none}."""
        own, star = self._section(agent), self._section("*")
        deny = set(own.get("deny") or []) | set(star.get("deny") or [])
        if tool in deny:
            return "deny", {}
        for section in (own, star):
            for rule in section.get("approval") or []:
                if isinstance(rule, dict) and rule.get("tool") == tool:
                    return "approval", {k: v for k, v in rule.items() if k != "tool"}
                if rule == tool:
                    return "approval", {}
        allow = set(own.get("allow") or []) | set(star.get("allow") or [])
        if tool in allow:
            return "allow", {}
        return "none", {}

    @staticmethod
    def constraint_violations(constraints: dict, args: dict) -> list[str]:
        """Arg constraints, e.g. max_amount_inr: 800000 (TRD §4)."""
        violations = []
        args = args or {}
        for key, cap in constraints.items():
            if not key.startswith("max_"):
                continue
            field = key[4:]  # max_amount_inr -> amount_inr
            value = args.get(field)
            if value is None and field == "amount_inr":
                value = args.get("amount")
            try:
                if value is not None and float(value) > float(cap):
                    violations.append(f"{field}={value} exceeds policy cap {key}={cap}")
            except (TypeError, ValueError):
                violations.append(f"{field}={value!r} is not comparable to policy cap {key}={cap}")
        return violations
