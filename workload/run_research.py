"""ControlTower demo workload 1: 5-agent Microsoft AutoGen research swarm.

    python run_research.py "Generate a market-research report on the Indian EV charging market"

Pipeline: planner -> research -> web -> analysis -> auditor (RoundRobinGroupChat,
one turn each). Every step is reported to the ControlTower at TOWER_URL via
ct_client (TRD section 2 events: run_started, agent_started, llm_call,
agent_message, agent_finished, run_finished+confidence).

Modes:
  CT_MOCK=1  deterministic canned agent outputs, no network LLM calls, no AutoGen
             import needed. Same event sequence as live.
  live       GitHub Models OpenAI-compatible endpoint (env GITHUB_TOKEN,
             GITHUB_MODELS_BASE_URL, CT_MODEL=gpt-4o-mini).
"""
import argparse
import os
import re
import sys
import time

from ct_client import CTClient, TowerError

DEFAULT_INTENT = "Generate a market-research report on the Indian EV charging market"
DEFAULT_BASE_URL = "https://models.github.ai/inference"

# (name, role_desc for agent_started, instruction for the live LLM agent)
PIPELINE = [
    ("planner", "Decomposes the goal into a research plan",
     "You are the planner in a 5-agent research pipeline. Produce a numbered research plan "
     "(max 5 items) for the user's goal. Under 100 words, plain text."),
    ("research", "Gathers market facts and figures",
     "You are the research agent. Using the plan above, list the key facts and figures you would "
     "gather, with source names (government releases, industry reports). Under 120 words."),
    ("web", "Verifies claims against web sources",
     "You are the web-verification agent. Cross-check the facts above; note any discrepancies "
     "between sources. Under 100 words."),
    ("analysis", "Synthesizes findings into insights",
     "You are the analysis agent. Synthesize the verified facts into 4-5 strategic insights. "
     "Under 120 words."),
    ("auditor", "Audits claims and scores confidence",
     "You are the auditor. Check the pipeline output for unsupported claims and summarize audit "
     "results in under 80 words. End with a final line exactly like: CONFIDENCE: <integer 0-100>"),
]

MOCK_OUTPUTS = {
    "planner": "Research plan: 1) market size and growth 2024-2032; 2) charger split AC/DC and "
               "utilization; 3) key operators and share; 4) policy stack (FAME-II, PM E-DRIVE); "
               "5) unit economics and risks.",
    "research": "India: ~25,200 public charging stations (Feb 2025, MoHI); market ~$1.4B 2024 to "
                "~$8.5B 2032 (CAGR ~25%, Mordor/CRISIL); FAME-II earmarked Rs 1,000 Cr for charging "
                "infra; operators: Tata Power (~5,500 points), ChargeZone, Statiq, Jio-bp, Ather Grid.",
    "web": "Verified against MoHI/PIB releases, IEA Global EV Outlook, CRISIL and Mordor reports. "
           "Station-count variance flagged: BEE 26,367 vs MoHI 25,202 (~5%). Market-size ranges "
           "consistent across two analyst houses.",
    "analysis": "Insights: DC fast charging is the highest-CAGR segment (~30%); top-3 operators hold "
                "<35% so the market is fragmented; policy tailwinds derisk capex; highway corridors "
                "and fleet depots are the entry wedge; breakeven needs ~8-10% utilization vs ~4-6% today.",
    "auditor": "Audit: all claims traceable to named sources; no hallucinated figures detected; one "
               "acceptable variance (station counts differ ~5% by source). Report approved for "
               "delivery. CONFIDENCE: 91",
}
MOCK_USAGE = {  # (tokens_in, tokens_out, latency_ms)
    "planner": (412, 96, 1450), "research": (608, 188, 2210), "web": (529, 142, 1830),
    "analysis": (771, 174, 2540), "auditor": (688, 102, 1320),
}
MOCK_CONFIDENCE = 91

HANDOFF_SUMMARY = {
    "planner": "Research plan with 5 workstreams; market size and policy first",
    "research": "Raw facts and figures collected; verify counts and shares",
    "web": "Verified dataset; source variances flagged for analysis",
    "analysis": "Draft synthesis with 5 strategic insights for audit",
}


def parse_confidence(auditor_text, default=88):
    m = re.search(r"CONFIDENCE:\s*(\d{1,3})", auditor_text or "")
    return max(0, min(100, int(m.group(1)))) if m else default


def emit_agent_turn(ct, idx, model, text, tokens_in, tokens_out, latency_ms):
    """Emit llm_call -> agent_message(next) -> agent_finished for agent idx; start the next agent."""
    name = PIPELINE[idx][0]
    ct.llm_call(name, model, tokens_in, tokens_out, latency_ms, purpose=f"{name} pipeline turn")
    if idx + 1 < len(PIPELINE):
        next_name = PIPELINE[idx + 1][0]
        ct.agent_message(name, next_name, HANDOFF_SUMMARY.get(name, text[:120]))
    ct.agent_finished(name, "success", text[:200])
    if idx + 1 < len(PIPELINE):
        nxt, role_desc, _ = PIPELINE[idx + 1]
        ct.agent_started(nxt, role_desc)


def run_mock(ct, model):
    ct.agent_started(PIPELINE[0][0], PIPELINE[0][1])
    for idx, (name, _role, _instr) in enumerate(PIPELINE):
        tokens_in, tokens_out, latency_ms = MOCK_USAGE[name]
        emit_agent_turn(ct, idx, model, MOCK_OUTPUTS[name], tokens_in, tokens_out, latency_ms)
    return MOCK_CONFIDENCE


def run_live(ct, intent, model):
    import asyncio
    import warnings

    warnings.filterwarnings("ignore", message="Resolved model mismatch")  # cosmetic autogen notice

    from autogen_agentchat.agents import AssistantAgent
    from autogen_agentchat.teams import RoundRobinGroupChat
    from autogen_ext.models.openai import OpenAIChatCompletionClient

    token = os.environ.get("GITHUB_TOKEN")
    if not token:
        raise RuntimeError("GITHUB_TOKEN not set (required for live mode; or set CT_MOCK=1)")
    base_url = os.environ.get("GITHUB_MODELS_BASE_URL", DEFAULT_BASE_URL)
    # models.github.ai requires publisher-prefixed ids (openai/gpt-4o-mini).
    api_model = model if "/" in model or "models.github.ai" not in base_url else f"openai/{model}"
    client = OpenAIChatCompletionClient(
        model=api_model, base_url=base_url, api_key=token,
        model_info={"vision": False, "function_calling": True, "json_output": True,
                    "family": "gpt-4o", "structured_output": True, "multiple_system_messages": True},
    )
    agents = [AssistantAgent(name, model_client=client, description=role, system_message=instr)
              for name, role, instr in PIPELINE]
    team = RoundRobinGroupChat(agents, max_turns=len(agents))
    expected = [name for name, _r, _i in PIPELINE]

    async def drive():
        auditor_text = ""
        idx = 0
        ct.agent_started(PIPELINE[0][0], PIPELINE[0][1])
        turn_start = time.monotonic()
        async for item in team.run_stream(task=intent):
            source = getattr(item, "source", None)
            content = getattr(item, "content", None)
            if source not in expected or not isinstance(content, str):
                continue  # task echo, TaskResult, or non-text payloads
            latency_ms = (time.monotonic() - turn_start) * 1000
            usage = getattr(item, "models_usage", None)
            tokens_in = getattr(usage, "prompt_tokens", None) or max(1, len(intent) // 4)
            tokens_out = getattr(usage, "completion_tokens", None) or max(1, len(content) // 4)
            emit_agent_turn(ct, idx, api_model, content, tokens_in, tokens_out, latency_ms)
            if source == "auditor":
                auditor_text = content
            idx += 1
            turn_start = time.monotonic()
            if idx >= len(expected):
                break
        if idx < len(expected):
            raise RuntimeError(f"swarm ended early after {idx}/{len(expected)} agent turns")
        await client.close()
        return parse_confidence(auditor_text)

    return asyncio.run(drive())


def main(argv=None):
    parser = argparse.ArgumentParser(description="ControlTower AutoGen research swarm")
    parser.add_argument("intent", nargs="?", default=DEFAULT_INTENT)
    parser.add_argument("--tower", default=None, help="Tower URL (default env TOWER_URL or http://localhost:8100)")
    args = parser.parse_args(argv)

    mock = os.environ.get("CT_MOCK", "0") == "1"
    model = os.environ.get("CT_MODEL", "gpt-4o-mini")
    ct = CTClient(tower_url=args.tower, run_prefix="research")
    print(f"[run_research] run_id={ct.run_id} tower={ct.base} mode={'MOCK' if mock else 'LIVE'}")

    try:
        ct.run_started(args.intent, initiated_by="operator")
        confidence = run_mock(ct, model) if mock else run_live(ct, args.intent, model)
        ct.run_finished("success", confidence)
        print(f"[run_research] done: success, confidence={confidence}")
        return 0
    except TowerError as exc:
        print(f"[run_research] FATAL tower error: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # LLM/swarm failure -> report incident, fail the run
        print(f"[run_research] swarm failure: {exc}", file=sys.stderr)
        try:
            ct.incident("orchestrator", "tool_failure", f"swarm aborted: {exc}")
            ct.run_finished("failed", 0)
        except TowerError:
            pass
        return 1


if __name__ == "__main__":
    sys.exit(main())
