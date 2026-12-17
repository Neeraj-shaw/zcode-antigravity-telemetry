/**
 * ZCode Desktop Native Extension (composer.status slot)
 *
 * Renders a live DeepSeek-Harness-style telemetry strip in ZCode's native
 * composer status bar:
 *   ⏱ 1259 tok/s · 🗄 77% · ○ 3% · ⚡ 142ms
 *
 * Combines live ZCode APIs (`models.onDidGenerate`, `context.get`) with real
 * session rollout logs (~/.zcode/cli/rollout/model-io-<session>.jsonl).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const TelemetryEngine = require('./src/telemetry-engine');
const HudRenderer = require('./src/hud-renderer');

const ITEM_ID = 'telemetry-hud';
const PUSH_THROTTLE_MS = 150;
const ROLLOUT_POLL_MIN_MS = 2000;
const STATE_FILE = path.join(os.homedir(), '.zcode', 'cli', 'telemetry', 'model-telemetry-state.json');

let ctx = null;
let activeSessionId = null;
let contextInfo = null;
let lastGeneration = null;
let disposables = [];
let pushTimer = null;
let lastPushAt = 0;
let lastRolloutAt = 0;
let scopeShape = null;
let rolloutMetrics = null;

const engine = new TelemetryEngine();
const renderer = new HudRenderer({ fontFamily: 'Terminal' });

function isEnabled() {
  try {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return state.enabled !== false;
  } catch {
    return true;
  }
}

function setEnabled(next) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    } catch {}
    state.enabled = Boolean(next);
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function refreshRollout(force = false) {
  const now = Date.now();
  if (!force && now - lastRolloutAt < ROLLOUT_POLL_MIN_MS) {
    return rolloutMetrics;
  }
  lastRolloutAt = now;
  try {
    const file = engine.findLatestZcodeRollout(activeSessionId);
    if (file) {
      rolloutMetrics = engine.analyzeZcodeRolloutFile(file);
    }
  } catch {}
  return rolloutMetrics;
}

function buildLiveMetrics() {
  const rCur = (rolloutMetrics && rolloutMetrics.current) || {};
  const modelId =
    (contextInfo && contextInfo.model && contextInfo.model.modelId) ||
    (lastGeneration && lastGeneration.model && lastGeneration.model.modelId) ||
    (rolloutMetrics && rolloutMetrics.model) ||
    'unknown';

  const contextWindow =
    (contextInfo && contextInfo.model && contextInfo.model.contextWindow) ||
    TelemetryEngine.resolveContextLimit(modelId);

  const usedTokens =
    contextInfo && contextInfo.estimatedTokens != null
      ? contextInfo.estimatedTokens
      : (rCur.currentTokens != null ? rCur.currentTokens : null);

  const contextUsagePercent =
    usedTokens != null && contextWindow > 0
      ? Math.min(100, parseFloat(((usedTokens / contextWindow) * 100).toFixed(1)))
      : (rCur.contextUsagePercent != null ? rCur.contextUsagePercent : null);

  const tokPerSec =
    lastGeneration && lastGeneration.outputTokensPerSecond != null
      ? lastGeneration.outputTokensPerSecond
      : (rCur.tokPerSec != null ? rCur.tokPerSec : null);

  const ttftMs =
    lastGeneration && lastGeneration.timeToFirstTokenMs != null
      ? lastGeneration.timeToFirstTokenMs
      : (rCur.ttftMs != null ? rCur.ttftMs : null);

  const hasData =
    tokPerSec != null ||
    rCur.cacheHitRate != null ||
    contextUsagePercent != null ||
    rCur.latencyMs != null;

  return {
    hasData,
    platform: 'zcode',
    model: modelId,
    contextLimit: contextWindow,
    current: {
      tokPerSec,
      ttftMs,
      latencyMs: rCur.latencyMs != null ? rCur.latencyMs : null,
      cacheHitRate: rCur.cacheHitRate != null ? rCur.cacheHitRate : null,
      contextUsagePercent,
      currentTokens: usedTokens
    }
  };
}

function pushSlotPatch(patch) {
  if (!ctx || !ctx.slots) return false;
  const scopes = scopeShape
    ? [scopeShape]
    : (activeSessionId ? [{ sessionId: activeSessionId }, `session:${activeSessionId}`] : []);

  for (const scope of scopes) {
    try {
      ctx.slots.update(ITEM_ID, patch, scope);
      scopeShape = scope;
      return true;
    } catch {}
  }

  try {
    ctx.slots.update(ITEM_ID, patch);
    scopeShape = null;
    return true;
  } catch {
    return false;
  }
}

function pushNow(forceRollout = false) {
  if (!ctx) return;
  lastPushAt = Date.now();

  try {
    if (!isEnabled()) {
      pushSlotPatch({ text: '', tooltip: '', visible: false });
      return;
    }

    refreshRollout(forceRollout);
    const metrics = buildLiveMetrics();
    if (!metrics.hasData) {
      return;
    }

    const text = renderer.renderCompactSlot(metrics);
    const tooltip = renderer.renderSlotTooltip(metrics);
    pushSlotPatch({ text, tooltip, visible: true });
  } catch (err) {
    try {
      ctx.log && ctx.log.warn(`model-telemetry push failed: ${err && err.message}`);
    } catch {}
  }
}

function schedulePush(delay = 0, forceRollout = false) {
  if (pushTimer) return;
  const wait = Math.max(delay, PUSH_THROTTLE_MS - (Date.now() - lastPushAt));
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pushNow(forceRollout);
  }, Math.max(0, wait));
}

async function refreshContext() {
  if (!ctx || !ctx.context) return;
  try {
    contextInfo = await ctx.context.get();
    if (contextInfo && contextInfo.sessionId) {
      activeSessionId = contextInfo.sessionId;
    }
  } catch {}
}

async function activate(extension) {
  ctx = extension;
  try {
    ctx.log && ctx.log.info('zcode-antigravity-telemetry extension activating');
  } catch {}

  try {
    disposables.push(
      ctx.commands.register(ITEM_ID, () => {
        setEnabled(!isEnabled());
        pushNow(true);
      })
    );
  } catch {}

  await refreshContext();

  try {
    disposables.push(
      ctx.context.onDidChange(() => {
        refreshContext().then(() => pushNow(false)).catch(() => {});
      })
    );
  } catch {}

  try {
    disposables.push(
      ctx.models.onDidGenerate((ev) => {
        if (!ev) return;
        if (activeSessionId && ev.sessionId && ev.sessionId !== activeSessionId) return;
        lastGeneration = ev;
        const isFinal = ev.phase === 'final';
        schedulePush(isFinal ? 0 : PUSH_THROTTLE_MS, isFinal);
      })
    );
  } catch {}

  const interval = setInterval(() => pushNow(false), 5000);
  disposables.push({ dispose: () => clearInterval(interval) });

  schedulePush(0, true);
}

function deactivate() {
  for (const d of disposables) {
    try {
      d.dispose();
    } catch {}
  }
  disposables = [];
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  ctx = null;
  activeSessionId = null;
  contextInfo = null;
  lastGeneration = null;
  scopeShape = null;
  rolloutMetrics = null;
}

exports.activate = activate;
exports.deactivate = deactivate;
exports._buildLiveMetrics = buildLiveMetrics;
