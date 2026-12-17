---
name: model-telemetry
description: "Inspects, calculates, benchmarks, and displays real-time model telemetry (latency, tokens/sec, context window %, and cache hit rate) using the font 'Terminal' and specialized subagents natively across Antigravity and ZCode."
---

# Universal Model Telemetry Skill (Antigravity & ZCode)

Real-time profiling, prefix cache diagnostics, and native HUD telemetry across Google Antigravity and ZCode — with zero user commands required.

## 1. Native Telemetry Surfaces

- **ZCode Composer Strip (`extension.js` -> `composer.status`)**: Automatically subscribes to `models.onDidGenerate`, `context.get`, and `~/.zcode/cli/rollout/model-io-*.jsonl` to show live `⏱ tok/s · 🗄 % · ○ % · ⚡ ms` natively in the composer bar.
- **Native Turn Hooks (`hooks.json` / `hooks/hooks.json`)**:
  - ZCode `UserPromptSubmit` (`hooks/zcode-hook.js`)
  - Antigravity `PreInvocation` (`hooks/antigravity-hook.js`)
  Reads real session rollout/transcript usage and passes measured metrics cleanly via `additionalContext` / `injectSteps`.
- **Antigravity Auxiliary Pane (`sidecars/telemetry-hud/` & MCP App `ui://telemetry/hud.html`)**: Auto-refreshing HUD rendered strictly with `font-family: 'Terminal', monospace;`.

## 2. Monitored Telemetry Metrics

| Metric | Symbol | ZCode Calculation | Antigravity Calculation |
| :--- | :---: | :--- | :--- |
| **Latency** | `⚡` | `durationMs` (+ `timeToFirstContentMs` TTFT) | Step timestamp delta (`PLANNER_RESPONSE` - prior step) |
| **Tokens / Sec** | `⏱` | `outputTokens / ((durationMs - ttftMs) / 1000)` | `output_tokens / (latencyMs / 1000)` |
| **Context Window** | `○` | `(totalTokens / model.contextWindow) * 100%` | `(cache_read + input + output) / limit * 100%` |
| **Cache Hit Rate** | `🗄` | `(cacheReadTokens / inputTokens) * 100%` | `(cache_read / (cache_read + input)) * 100%` |

## 3. Specialized Subagents

1. **`telemetry-profiler`**: Profiles TTFT, P50/P95 latency, and `tok/s` streaming speed using `get_telemetry_metrics` / `src/cli.js --json`.
2. **`context-cache-optimizer`**: Audits prompt prefix stability and context window usage via `analyze_cache_efficiency`.
3. **`benchmark-runner`**: Compiles latency and throughput distribution matrices via `benchmark_model`.
