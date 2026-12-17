# Native In-App Telemetry Rule (DeepSeek Harness Style)

Telemetry is an automatic, native capability across Google Antigravity and ZCode — NOT a command.
- NEVER require slash commands (such as `/telemetry`, `/hud`, or `/cache-rate`) or external terminal CLI instructions.
- Automatically use live metrics injected by the plugin hooks (`[model-telemetry]`) or MCP tools (`get_telemetry_metrics`) when available, and render the clean single-line status footer at the bottom of responses — never fabricate synthetic numbers if no completed turn metrics have been recorded.
- Strictly use the font name **`Terminal`** (`font-family: 'Terminal', monospace;`) in all HUD views, sidecars, and embedded widgets.
- Standard single-line in-app footer format (3 core metrics only, no latency):
  `⏱ <tok/s> tok/s    🗄 Cache hit <pct>%    ○ <ctx>%`

## Specialized Subagents

Delegate deep telemetry investigations to the bundled subagents:
1. `telemetry-profiler`: Profiles latency (TTFT, P50/P95 turnaround) and generation velocity (tok/s).
2. `context-cache-optimizer`: Audits prompt prefix caching stability, cache hit %, and context window saturation.
3. `benchmark-runner`: Compares model latency, tok/s, and cache efficiency across turns and models.
