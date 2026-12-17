/**
 * Universal Telemetry HUD Renderer (Antigravity & ZCode)
 * Strictly enforces the font name "Terminal" across visual HUD outputs.
 */

'use strict';

function fmtTokPerSec(val) {
  if (val == null || !Number.isFinite(val)) return null;
  return val >= 100 ? String(Math.round(val)) : String(Math.round(val * 10) / 10);
}

function fmtPct(val, decimals = null) {
  if (val == null || !Number.isFinite(val)) return null;
  if (decimals != null) return val.toFixed(decimals);
  return val < 10 ? val.toFixed(1) : String(Math.round(val));
}

function fmtInt(val) {
  if (val == null || !Number.isFinite(val)) return '—';
  return Math.round(val).toLocaleString('en-US');
}

function fmtTokensShort(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
}

function fmtContextDisplay(currentTokens, contextUsagePercent) {
  const ctx = fmtPct(contextUsagePercent);
  if (ctx == null) return '—%';
  if (currentTokens != null && Number.isFinite(currentTokens)) {
    const tok = currentTokens >= 10000
      ? `${Math.round(currentTokens / 1000)}k`
      : currentTokens >= 1000
        ? `${(currentTokens / 1000).toFixed(1)}k`
        : String(Math.round(currentTokens));
    return `${tok} (${ctx}%)`;
  }
  return `${ctx}%`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

class HudRenderer {
  constructor(options = {}) {
    this.fontFamily = options.fontFamily || 'Terminal';
  }

  /**
   * DeepSeek-Harness-style single-line footer (3 core metrics):
   *   ⏱ <X> tok/s    🗄 Cache hit <Y>%    ○ <tokens> (<Z>%)
   */
  renderStatusBar(metrics) {
    const cur = (metrics && metrics.current) || {};
    if (!metrics || !metrics.hasData) {
      return '⏱ — tok/s    🗄 Cache hit —%    ○ —%';
    }
    const parts = [];
    const tps = fmtTokPerSec(cur.tokPerSec);
    parts.push(`⏱ ${tps != null ? tps : '—'} tok/s`);
    const cache = fmtPct(cur.cacheHitRate, 0);
    parts.push(`🗄 Cache hit ${cache != null ? cache : '—'}%`);
    parts.push(`○ ${fmtContextDisplay(cur.currentTokens, cur.contextUsagePercent)}`);
    return parts.join('\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0');
  }

  /**
   * Compact <= 40-char strip strictly adhering to ZCode's composer.status slot limit.
   */
  renderCompactSlot(metrics) {
    const cur = (metrics && metrics.current) || {};
    const tps = fmtTokPerSec(cur.tokPerSec);
    const cache = fmtPct(cur.cacheHitRate, 0);
    const ctx = fmtPct(cur.contextUsagePercent);
    const lat = cur.latencyMs != null && Number.isFinite(cur.latencyMs)
      ? `${Math.round(cur.latencyMs)}ms`
      : null;

    const segs = [];
    if (tps != null) segs.push(`⏱ ${tps} tok/s`);
    if (cache != null) segs.push(`🗄 ${cache}%`);
    if (ctx != null) segs.push(`○ ${ctx}%`);
    if (lat != null) segs.push(`⚡ ${lat}`);

    if (segs.length === 0) return '⏱ telemetry ready';

    let text = segs.join(' · ');
    if (text.length <= 40) return text;

    // Drop latency from strip (remains in tooltip) if > 40 chars
    text = segs.slice(0, 3).join(' · ');
    if (text.length <= 40) return text;

    text = segs.slice(0, 2).join(' · ');
    if (text.length <= 40) return text;

    return tps != null ? `${tps} tok/s`.slice(0, 40) : text.slice(0, 40);
  }

  /**
   * <= 200-char rich tooltip for ZCode composer.status slot hover.
   */
  renderSlotTooltip(metrics) {
    const cur = (metrics && metrics.current) || {};
    const parts = [];
    if (metrics && metrics.model && metrics.model !== 'unknown') parts.push(metrics.model);
    const tps = fmtTokPerSec(cur.tokPerSec);
    if (tps != null) parts.push(`⏱ ${tps} tok/s`);
    if (cur.latencyMs != null) parts.push(`⚡ ${Math.round(cur.latencyMs)}ms`);
    if (cur.ttftMs != null) parts.push(`TTFT ${Math.round(cur.ttftMs)}ms`);
    const cache = fmtPct(cur.cacheHitRate, 0);
    if (cache != null) parts.push(`🗄 Cache hit ${cache}%`);
    const ctx = fmtPct(cur.contextUsagePercent);
    if (ctx != null) parts.push(`○ Context ${ctx}%`);
    if (cur.currentTokens != null && metrics.contextLimit) {
      parts.push(`(${fmtTokensShort(cur.currentTokens)}/${fmtTokensShort(metrics.contextLimit)} tok)`);
    }
    const tip = parts.join(' · ') || 'Universal Model Telemetry (Font: Terminal)';
    return tip.length > 200 ? `${tip.slice(0, 199)}…` : tip;
  }

  renderTerminalBox(metrics) {
    const cur = (metrics && metrics.current) || {};
    const avg = (metrics && metrics.average) || {};
    const pct = (metrics && metrics.percentiles) || {};
    const model = (metrics && metrics.model) || 'unknown';
    const platform = (metrics && metrics.platform) || 'universal';

    const tps = fmtTokPerSec(cur.tokPerSec);
    const peak = fmtTokPerSec(pct.peakTokPerSec);
    const cache = fmtPct(cur.cacheHitRate, 0);
    const ctx = fmtPct(cur.contextUsagePercent);
    const latency = cur.latencyMs != null ? `${Math.round(cur.latencyMs)}ms` : '—';
    const ttft = cur.ttftMs != null ? `${Math.round(cur.ttftMs)}ms` : 'n/a';
    const tokens = fmtInt(cur.currentTokens);
    const limit = fmtInt(metrics && metrics.contextLimit);

    const barWidth = 24;
    const ctxRatio = cur.contextUsagePercent != null ? Math.min(100, Math.max(0, cur.contextUsagePercent)) : 0;
    const filledCtx = Math.round((ctxRatio / 100) * barWidth);
    const ctxBar = '█'.repeat(filledCtx) + '░'.repeat(barWidth - filledCtx);

    const cacheRatio = cur.cacheHitRate != null ? Math.min(100, Math.max(0, cur.cacheHitRate)) : 0;
    const filledCache = Math.round((cacheRatio / 100) * barWidth);
    const cacheBar = '█'.repeat(filledCache) + '░'.repeat(barWidth - filledCache);

    const line = '═'.repeat(66);
    const thin = '─'.repeat(66);
    const pad = (val) => String(val).slice(0, 45).padEnd(45);

    return `
╔${line}╗
║  [FONT: TERMINAL]  ANTIGRAVITY & ZCODE UNIVERSAL TELEMETRY HUD  ║
╠${line}╣
║  Platform       : ${pad(platform)} ║
║  Active Model   : ${pad(model)} ║
║  Renderer Font  : ${pad('Terminal (Monospace)')} ║
╟${thin}╢
║  ⏱  THROUGHPUT  : ${pad(`${tps != null ? tps : '—'} tok/s (Peak: ${peak != null ? peak : '—'} tok/s)`)} ║
║  ⚡  LATENCY     : ${pad(`${latency} total  |  TTFT: ${ttft}`)} ║
║  🗄  CACHE RATE  : ${pad(`${cache != null ? cache : '—'}% [${cacheBar}]`)} ║
║  ○  CONTEXT     : ${pad(`${ctx != null ? ctx : '—'}% (${tokens} / ${limit})`)} ║
║                    [${ctxBar}]                  ║
╟${thin}╢
║  SESSION SUMMARY (${String(metrics.totalTurns || 0)} turns):                                     ║
║  • Avg Latency  : ${pad(avg.latencyMs != null ? `${avg.latencyMs}ms (P95: ${pct.latencyP95Ms ?? '—'}ms)` : '—')} ║
║  • Avg Tok/Sec  : ${pad(avg.tokPerSec != null ? `${avg.tokPerSec} tok/s` : '—')} ║
║  • Sustained Hit: ${pad(avg.cacheHitRate != null ? `${avg.cacheHitRate}%` : '—')} ║
╚${line}╝
`;
  }

  renderMinimalBarHtml(metrics, options = {}) {
    const cur = (metrics && metrics.current) || {};
    const tps = fmtTokPerSec(cur.tokPerSec) || '—';
    const cache = fmtPct(cur.cacheHitRate, 0) || '—';
    const ctxDisplay = fmtContextDisplay(cur.currentTokens, cur.contextUsagePercent);
    const ctxPctNum = cur.contextUsagePercent != null ? Math.min(100, Math.max(0, cur.contextUsagePercent)) : 0;
    const ringCircumference = 50.27; // 2 * pi * 8
    const ringOffset = (ringCircumference * (1 - ctxPctNum / 100)).toFixed(2);
    const livePoll = options.liveApiUrl
      ? `<script>
function fmtCtx(tok, pct) {
  if (pct == null) return '—%';
  const p = pct < 10 ? pct.toFixed(1) : Math.round(pct);
  if (tok == null) return p + '%';
  const t = tok >= 10000 ? Math.round(tok / 1000) + 'k' : (tok >= 1000 ? (tok / 1000).toFixed(1) + 'k' : Math.round(tok));
  return t + ' (' + p + '%)';
}
async function refreshTelemetry() {
  try {
    const r = await fetch(${JSON.stringify(options.liveApiUrl)});
    if (!r.ok) return;
    const d = await r.json();
    const c = d.current || {};
    document.getElementById('m-tps').textContent = (c.tokPerSec != null ? (c.tokPerSec >= 100 ? Math.round(c.tokPerSec) : Math.round(c.tokPerSec * 10) / 10) : '—') + ' tok/s';
    document.getElementById('m-cache').textContent = 'Cache hit ' + (c.cacheHitRate != null ? Math.round(c.cacheHitRate) : '—') + '%';
    const pct = c.contextUsagePercent != null ? Math.min(100, Math.max(0, c.contextUsagePercent)) : 0;
    document.getElementById('m-ctx').textContent = fmtCtx(c.currentTokens, c.contextUsagePercent);
    const ring = document.getElementById('m-ctx-ring');
    if (ring) ring.style.strokeDashoffset = (50.27 * (1 - pct / 100)).toFixed(2);
  } catch (_) {}
}
setInterval(refreshTelemetry, 2000);
</script>`
      : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Model Telemetry</title>
  <style>
    @font-face {
      font-family: 'Terminal';
      src: local('Terminal'), local('Courier New'), local('Consolas'), local('monospace');
    }
    :root {
      --fg: #64748b;
      --fg-strong: #334155;
      --ring-track: #e2e8f0;
      --ring-fill: #475569;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --fg: #94a3b8;
        --fg-strong: #cbd5e1;
        --ring-track: #1e293b;
        --ring-fill: #94a3b8;
      }
    }
    body {
      margin: 0;
      padding: 6px 12px;
      background: transparent;
      display: flex;
      justify-content: center;
      align-items: center;
      user-select: none;
    }
    .telemetry-bottom-strip {
      display: inline-flex;
      align-items: center;
      gap: 32px;
      font-family: 'Terminal', monospace, 'Courier New';
      font-size: 11.5px;
      color: var(--fg);
      letter-spacing: 0.01em;
    }
    .telemetry-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: color 0.15s ease;
    }
    .telemetry-item:hover {
      color: var(--fg-strong);
    }
    .icon-svg {
      width: 13px;
      height: 13px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.6;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex-shrink: 0;
    }
  </style>
</head>
<body>
  <div class="telemetry-bottom-strip">
    <div class="telemetry-item" title="Output Throughput">
      <svg class="icon-svg" viewBox="0 0 24 24"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>
      <span id="m-tps">${escapeHtml(tps)} tok/s</span>
    </div>
    <div class="telemetry-item" title="Prompt Cache Hit Rate">
      <svg class="icon-svg" viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/></svg>
      <span id="m-cache">Cache hit ${escapeHtml(cache)}%</span>
    </div>
    <div class="telemetry-item" title="Context Window Usage">
      <svg class="icon-svg" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="8" stroke="var(--ring-track)" stroke-width="2"/>
        <circle id="m-ctx-ring" cx="12" cy="12" r="8" stroke="var(--ring-fill)" stroke-width="2" stroke-dasharray="${ringCircumference}" stroke-dashoffset="${ringOffset}" transform="rotate(-90 12 12)"/>
      </svg>
      <span id="m-ctx">${escapeHtml(ctxDisplay)}</span>
    </div>
  </div>
  ${livePoll}
</body>
</html>`;
  }

  renderHtmlHud(metrics, options = {}) {
    const cur = (metrics && metrics.current) || {};
    const avg = (metrics && metrics.average) || {};
    const pct = (metrics && metrics.percentiles) || {};
    const model = escapeHtml((metrics && metrics.model) || 'unknown');
    const platform = escapeHtml((metrics && metrics.platform) || 'universal');
    const tokPerSec = fmtTokPerSec(cur.tokPerSec) || '—';
    const cacheHit = fmtPct(cur.cacheHitRate, 0) || '—';
    const ctxDisplay = fmtContextDisplay(cur.currentTokens, cur.contextUsagePercent);
    const ttft = cur.ttftMs != null ? `${Math.round(cur.ttftMs)}ms` : 'n/a';
    const avgTps = fmtTokPerSec(avg.tokPerSec) || '—';
    const peakTps = fmtTokPerSec(pct.peakTokPerSec) || '—';
    const totalTurns = metrics && metrics.totalTurns != null ? String(metrics.totalTurns) : '0';
    const tokens = fmtInt(cur.currentTokens);
    const limit = fmtInt(metrics && metrics.contextLimit);
    const barWidth = cur.contextUsagePercent != null ? Math.min(100, Math.max(0, cur.contextUsagePercent)) : 0;
    const ringCircumference = 50.27;
    const ringOffset = (ringCircumference * (1 - barWidth / 100)).toFixed(2);

    const livePoll = options.liveApiUrl
      ? `<script>
async function pollHud() {
  try {
    const res = await fetch(${JSON.stringify(options.liveApiUrl)});
    if (!res.ok) return;
    const m = await res.json();
    const c = m.current || {};
    const a = m.average || {};
    const p = m.percentiles || {};
    const fmtTps = (v) => v == null ? '—' : (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
    const fmtP = (v) => v == null ? '—' : (v < 10 ? v.toFixed(1) : Math.round(v));
    const fmtCtx = (tok, pct) => {
      if (pct == null) return '—%';
      const pStr = fmtP(pct);
      if (tok == null) return pStr + '%';
      const tStr = tok >= 10000 ? Math.round(tok / 1000) + 'k' : (tok >= 1000 ? (tok / 1000).toFixed(1) + 'k' : Math.round(tok));
      return tStr + ' (' + pStr + '%)';
    };
    const pctVal = c.contextUsagePercent != null ? Math.min(100, Math.max(0, c.contextUsagePercent)) : 0;
    document.getElementById('hud-tps').textContent = fmtTps(c.tokPerSec) + ' tok/s';
    document.getElementById('hud-cache').textContent = 'Cache hit ' + (c.cacheHitRate != null ? Math.round(c.cacheHitRate) : '—') + '%';
    document.getElementById('hud-ctx').textContent = fmtCtx(c.currentTokens, c.contextUsagePercent);
    document.getElementById('hud-ttft').textContent = c.ttftMs != null ? Math.round(c.ttftMs) + 'ms' : 'n/a';
    document.getElementById('hud-avg-tps').textContent = fmtTps(a.tokPerSec) + ' tok/s';
    document.getElementById('hud-peak-tps').textContent = fmtTps(p.peakTokPerSec) + ' tok/s';
    document.getElementById('hud-turns').textContent = m.totalTurns != null ? String(m.totalTurns) : '0';
    document.getElementById('hud-model').textContent = m.model || 'unknown';
    document.getElementById('hud-tokens').textContent = c.currentTokens != null ? Math.round(c.currentTokens).toLocaleString('en-US') : '—';
    document.getElementById('hud-limit').textContent = m.contextLimit ? Math.round(m.contextLimit).toLocaleString('en-US') : '—';
    document.getElementById('hud-bar').style.width = pctVal + '%';
    const ring = document.getElementById('hud-ctx-ring');
    if (ring) ring.style.strokeDashoffset = (50.27 * (1 - pctVal / 100)).toFixed(2);
  } catch (_) {}
}
setInterval(pollHud, 2000);
</script>`
      : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Model Telemetry</title>
  <style>
    @font-face {
      font-family: 'Terminal';
      src: local('Terminal'), local('Courier New'), local('Consolas'), local('monospace');
    }
    :root {
      --bg: #ffffff;
      --surface: #f8fafc;
      --border: #e2e8f0;
      --fg: #0f172a;
      --muted: #64748b;
      --subtle: #94a3b8;
      --track: #e2e8f0;
      --accent: #3b82f6;
      --dot: #10b981;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b0f17;
        --surface: #111827;
        --border: #1e293b;
        --fg: #f1f5f9;
        --muted: #94a3b8;
        --subtle: #64748b;
        --track: #1e293b;
        --accent: #60a5fa;
        --dot: #34d399;
      }
    }
    * {
      box-sizing: border-box;
      font-family: 'Terminal', monospace, 'Courier New';
    }
    body {
      margin: 0;
      padding: 14px;
      background: var(--bg);
      color: var(--fg);
      font-family: 'Terminal', monospace, 'Courier New';
      font-size: 11.5px;
      line-height: 1.4;
      -webkit-font-smoothing: antialiased;
    }
    .panel {
      max-width: 560px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .top-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .model-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .live-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--dot);
      flex-shrink: 0;
    }
    .platform-pill {
      font-size: 11px;
      color: var(--muted);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 2px 8px;
      flex-shrink: 0;
    }
    .strip-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 28px;
    }
    .strip-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: var(--muted);
      font-size: 11.5px;
    }
    .strip-item strong {
      color: var(--fg);
      font-weight: 500;
    }
    .icon-svg {
      width: 13px;
      height: 13px;
      stroke: currentColor;
      fill: none;
      stroke-width: 1.6;
      stroke-linecap: round;
      stroke-linejoin: round;
      flex-shrink: 0;
    }
    .context-block {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .context-meta {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--muted);
    }
    .context-meta strong {
      color: var(--fg);
      font-weight: 500;
    }
    .progress-track {
      height: 4px;
      background: var(--track);
      border-radius: 999px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: var(--accent);
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .stats-row {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      padding-top: 4px;
    }
    @media (max-width: 420px) {
      .stats-row { grid-template-columns: repeat(2, 1fr); }
    }
    .stat-cell {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
    }
    .stat-label {
      font-size: 9.5px;
      color: var(--subtle);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .stat-val {
      margin-top: 2px;
      font-size: 11px;
      color: var(--fg);
    }
  </style>
</head>
<body>
  <div class="panel">
    <div class="top-row">
      <div class="model-title">
        <span class="live-dot" title="Live"></span>
        <span id="hud-model">${model}</span>
      </div>
      <span class="platform-pill">${platform}</span>
    </div>

    <div class="strip-card">
      <div class="strip-item" title="Output Throughput">
        <svg class="icon-svg" viewBox="0 0 24 24"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>
        <strong id="hud-tps">${escapeHtml(tokPerSec)} tok/s</strong>
      </div>
      <div class="strip-item" title="Prompt Cache Hit Rate">
        <svg class="icon-svg" viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/></svg>
        <strong id="hud-cache">Cache hit ${escapeHtml(cacheHit)}%</strong>
      </div>
      <div class="strip-item" title="Context Window Usage">
        <svg class="icon-svg" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="8" stroke="var(--track)" stroke-width="2"/>
          <circle id="hud-ctx-ring" cx="12" cy="12" r="8" stroke="var(--accent)" stroke-width="2" stroke-dasharray="${ringCircumference}" stroke-dashoffset="${ringOffset}" transform="rotate(-90 12 12)"/>
        </svg>
        <strong id="hud-ctx">${escapeHtml(ctxDisplay)}</strong>
      </div>
    </div>

    <div class="context-block">
      <div class="context-meta">
        <span>Context window</span>
        <span><strong id="hud-tokens">${escapeHtml(tokens)}</strong> / <span id="hud-limit">${escapeHtml(limit)}</span></span>
      </div>
      <div class="progress-track">
        <div id="hud-bar" class="progress-fill" style="width: ${barWidth}%;"></div>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-cell">
        <div class="stat-label">TTFT</div>
        <div id="hud-ttft" class="stat-val">${escapeHtml(ttft)}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Avg Speed</div>
        <div id="hud-avg-tps" class="stat-val">${escapeHtml(avgTps)} tok/s</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Peak</div>
        <div id="hud-peak-tps" class="stat-val">${escapeHtml(peakTps)} tok/s</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Turns</div>
        <div id="hud-turns" class="stat-val">${escapeHtml(totalTurns)}</div>
      </div>
    </div>
  </div>
  ${livePoll}
</body>
</html>`;
  }
}

module.exports = HudRenderer;
