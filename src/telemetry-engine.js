/**
 * Universal Telemetry Engine for Google Antigravity & ZCode
 *
 * Computes real metrics from native session logs:
 * - Antigravity: ~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
 * - ZCode:       ~/.zcode/cli/rollout/model-io-<sessionId>.jsonl
 *
 * Metrics:
 * - Model Latency (TTFT when available & turnaround duration in ms)
 * - Generation Throughput (tok/s)
 * - Context Window Utilization (% and tokens / limit)
 * - Prompt Prefix Cache Hit Rate (%)
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const TAIL_BYTES = 64 * 1024;
const HEAD_BYTES = 4 * 1024;
const SCAN_STEP = 1024 * 1024;
const SCAN_MAX = 64 * 1024 * 1024;
const RECORD_START = '\n{"completedAt"';

// Ordered specific-to-generic model context limits (tokens).
const MODEL_CONTEXT_LIMITS = [
  ['gemini-4', 1048576],
  ['gemini-3.8-pro', 2097152],
  ['gemini-3.8-flash', 1048576],
  ['gemini-3-pro', 2097152],
  ['gemini-3', 1048576],
  ['gemini-2.5-pro', 2097152],
  ['gemini-2.5-flash', 1048576],
  ['gemini', 1048576],
  ['glm-5', 200000],
  ['glm-4', 131072],
  ['claude', 200000],
  ['deepseek', 131072],
  ['gpt-5', 400000],
  ['gpt-4', 128000],
  ['o3', 200000],
  ['o4', 200000],
  ['kimi', 256000],
  ['qwen', 131072],
  ['doubao', 256000],
  ['grok', 131072]
];

function resolveContextLimit(modelId) {
  const envLimit = Number(process.env.MODEL_TELEMETRY_CONTEXT_LIMIT || process.env.LIVE_HUD_CONTEXT_LIMIT);
  if (Number.isFinite(envLimit) && envLimit > 0) return envLimit;
  const id = String(modelId || '').toLowerCase();
  for (const [pattern, limit] of MODEL_CONTEXT_LIMITS) {
    if (id.includes(pattern)) return limit;
  }
  return 1048576;
}

function tryParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readRangeSync(fd, position, length) {
  const buf = Buffer.alloc(length);
  const bytesRead = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

function percentile(sortedValues, p) {
  if (!sortedValues || sortedValues.length === 0) return null;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1)
  );
  return sortedValues[idx];
}

class TelemetryEngine {
  constructor(options = {}) {
    this.modelName = options.modelName || null;
    this.contextLimit = options.contextLimit || null;
    this.transcriptPath = options.transcriptPath || null;
    this.rolloutDir = options.rolloutDir
      || process.env.MODEL_TELEMETRY_ROLLOUT_DIR
      || path.join(os.homedir(), '.zcode', 'cli', 'rollout');
    this.antigravityBrainDir = options.antigravityBrainDir || this.resolveAntigravityBrainDir();
    this.history = [];
  }

  resolveAntigravityBrainDir() {
    const sidecarAppData = process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR;
    if (sidecarAppData) {
      const candidate = path.join(sidecarAppData, 'brain');
      if (fs.existsSync(candidate)) return candidate;
    }
    return process.env.MODEL_TELEMETRY_BRAIN_DIR || path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  }

  resolveContextLimit(model) {
    if (this.contextLimit && Number.isFinite(this.contextLimit)) return this.contextLimit;
    return resolveContextLimit(model || this.modelName);
  }

  findLatestAntigravityTranscript(conversationId = null) {
    const convId = conversationId || process.env.ANTIGRAVITY_CONVERSATION_ID;
    if (convId) {
      if (!fs.existsSync(this.antigravityBrainDir)) return null;
      const exact = path.join(this.antigravityBrainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      return fs.existsSync(exact) ? exact : null;
    }

    if (!fs.existsSync(this.antigravityBrainDir)) return null;
    try {
      const candidates = fs.readdirSync(this.antigravityBrainDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name !== 'scratch')
        .map((d) => {
          const tPath = path.join(this.antigravityBrainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
          if (!fs.existsSync(tPath)) return null;
          return { path: tPath, mtimeMs: fs.statSync(tPath).mtimeMs };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      return candidates.length > 0 ? candidates[0].path : null;
    } catch {
      return null;
    }
  }

  findLatestZcodeRollout(sessionId = null) {
    if (!fs.existsSync(this.rolloutDir)) return null;
    try {
      const files = fs.readdirSync(this.rolloutDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.startsWith('model-io-') && e.name.endsWith('.jsonl'))
        .map((e) => e.name);

      if (sessionId) {
        const exact = files.find((f) => f === `model-io-${sessionId}.jsonl`);
        return exact ? path.join(this.rolloutDir, exact) : null;
      }

      const now = Date.now();
      let latest = null;
      for (const f of files) {
        try {
          const full = path.join(this.rolloutDir, f);
          const st = fs.statSync(full);
          if (now - st.mtimeMs > 24 * 60 * 60 * 1000) continue;
          if (!latest || st.mtimeMs > latest.mtimeMs) {
            latest = { path: full, mtimeMs: st.mtimeMs };
          }
        } catch {}
      }
      return latest ? latest.path : null;
    } catch {
      return null;
    }
  }

  /**
   * Auto-detects the most recent active log source across Antigravity and ZCode,
   * or reads an explicitly provided path / sessionId / conversationId.
   */
  analyze(options = {}) {
    if (options.transcriptPath && fs.existsSync(options.transcriptPath)) {
      if (options.transcriptPath.endsWith('.jsonl') && path.basename(options.transcriptPath).startsWith('model-io-')) {
        return this.analyzeZcodeRolloutFile(options.transcriptPath);
      }
      return this.analyzeAntigravityTranscript(options.transcriptPath);
    }

    if (options.platform === 'zcode') {
      const rollout = this.findLatestZcodeRollout(options.sessionId || null);
      return rollout ? this.analyzeZcodeRolloutFile(rollout) : this.emptyMetrics('zcode');
    }

    if (options.platform === 'antigravity') {
      const transcript = this.findLatestAntigravityTranscript(options.conversationId || null);
      return transcript ? this.analyzeAntigravityTranscript(transcript) : this.emptyMetrics('antigravity');
    }

    if (options.sessionId) {
      const rollout = this.findLatestZcodeRollout(options.sessionId);
      return rollout ? this.analyzeZcodeRolloutFile(rollout) : this.emptyMetrics('zcode');
    }

    if (options.conversationId) {
      const transcript = this.findLatestAntigravityTranscript(options.conversationId);
      return transcript ? this.analyzeAntigravityTranscript(transcript) : this.emptyMetrics('antigravity');
    }

    if (this.transcriptPath && fs.existsSync(this.transcriptPath)) {
      if (path.basename(this.transcriptPath).startsWith('model-io-')) {
        return this.analyzeZcodeRolloutFile(this.transcriptPath);
      }
      return this.analyzeAntigravityTranscript(this.transcriptPath);
    }

    const agyPath = this.findLatestAntigravityTranscript();
    const zcodePath = this.findLatestZcodeRollout();

    if (agyPath && zcodePath) {
      const agyMtime = fs.statSync(agyPath).mtimeMs;
      const zcodeMtime = fs.statSync(zcodePath).mtimeMs;
      return zcodeMtime > agyMtime
        ? this.analyzeZcodeRolloutFile(zcodePath)
        : this.analyzeAntigravityTranscript(agyPath);
    }
    if (agyPath) return this.analyzeAntigravityTranscript(agyPath);
    if (zcodePath) return this.analyzeZcodeRolloutFile(zcodePath);

    return this.emptyMetrics();
  }

  // Alias preserved for backwards compatibility
  analyzeTranscript(customPath = null) {
    return this.analyze(customPath ? { transcriptPath: customPath } : {});
  }

  analyzeAntigravityTranscript(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return this.emptyMetrics('antigravity');

    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.trim().split('\n');
      const turns = [];
      let prevStepMs = null;
      let detectedModel = this.modelName;

      for (let i = 0; i < lines.length; i++) {
        const entry = tryParseJson(lines[i]);
        if (!entry) continue;

        const entryMs = entry.created_at ? Date.parse(entry.created_at) : NaN;

        if (entry.type === 'USER_INPUT' || entry.type === 'GENERIC') {
          if (Number.isFinite(entryMs)) prevStepMs = entryMs;
          continue;
        }

        if (entry.type === 'PLANNER_RESPONSE' && entry.input_tokens !== undefined) {
          if (entry.model) detectedModel = entry.model;
          const limit = resolveContextLimit(detectedModel);

          const latencyMs = (Number.isFinite(prevStepMs) && Number.isFinite(entryMs) && entryMs > prevStepMs)
            ? entryMs - prevStepMs
            : null;

          const inputTokens = Number(entry.input_tokens) || 0;
          const cacheReadTokens = Number(entry.cache_read_tokens) || 0;
          const outputTokens = Number(entry.output_tokens) || 0;
          const totalPromptTokens = cacheReadTokens + inputTokens;
          const totalTokens = totalPromptTokens + outputTokens;

          const cacheHitRate = totalPromptTokens > 0
            ? Math.round((cacheReadTokens * 1000) / totalPromptTokens) / 10
            : null;

          const tokPerSec = (latencyMs && latencyMs > 0 && outputTokens > 0)
            ? Math.round((outputTokens * 10000) / latencyMs) / 10
            : null;

          const contextUsagePercent = limit > 0
            ? Math.min(100, Math.round((totalTokens * 1000) / limit) / 10)
            : null;

          turns.push({
            step: entry.step_index ?? i,
            timestamp: entry.created_at || null,
            model: detectedModel || 'unknown',
            latencyMs,
            ttftMs: null, // Transcript does not record TTFT separately
            outputTokens,
            inputTokens,
            cacheReadTokens,
            totalTokens,
            tokPerSec,
            cacheHitRate,
            contextUsagePercent,
            contextLimit: limit
          });

          if (Number.isFinite(entryMs)) prevStepMs = entryMs;
        }
      }

      if (turns.length === 0) return this.emptyMetrics('antigravity', detectedModel);
      this.history = turns;
      return this.aggregateMetrics(turns, 'antigravity', filePath);
    } catch {
      return this.emptyMetrics('antigravity');
    }
  }

  /**
   * Reads a ZCode model-io-<sessionId>.jsonl rollout file using bounded tail + head scan.
   * Note: In ZCode usage records, `inputTokens` includes `cacheReadTokens`.
   */
  analyzeZcodeRolloutFile(filePath) {
    if (!filePath || !fs.existsSync(filePath)) return this.emptyMetrics('zcode');
    let fd;
    try {
      fd = fs.openSync(filePath, 'r');
      const size = fs.fstatSync(fd).size;
      if (size === 0) return this.emptyMetrics('zcode');

      const tailStart = Math.max(0, size - TAIL_BYTES);
      const tailText = readRangeSync(fd, tailStart, size - tailStart).toString('utf8');
      const nl = tailText.lastIndexOf('\n', tailText.length - 1 - (tailText.endsWith('\n') ? 1 : 0));
      const line = (nl >= 0 ? tailText.slice(nl + 1) : tailText).trim();
      if (!line) return this.emptyMetrics('zcode');

      let record = tryParseJson(line);
      let metricsInput = null;

      if (record && record.response && record.response.usage) {
        const u = record.response.usage;
        metricsInput = {
          inputTokens: Number(u.inputTokens),
          outputTokens: Number(u.outputTokens),
          cacheReadTokens: u.cacheReadTokens != null ? Number(u.cacheReadTokens) : null,
          totalTokens: u.totalTokens != null ? Number(u.totalTokens) : (Number(u.inputTokens) + Number(u.outputTokens)),
          durationMs: record.durationMs != null ? Number(record.durationMs) : null,
          ttftMs: record.timeToFirstContentMs != null ? Number(record.timeToFirstContentMs) : null,
          startedAt: record.startedAt || null,
          completedAt: record.completedAt || null,
          model: (record.model && record.model.modelId) || this.modelName || 'unknown'
        };
      } else {
        const usage = this.extractUsageFromTail(line);
        if (!usage) return this.emptyMetrics('zcode');
        const headOffset = this.findRecordHead(fd, size, tailStart + Math.max(0, nl) + 1);
        const head = headOffset >= 0 ? this.readRecordHead(fd, headOffset) : {};
        metricsInput = {
          ...usage,
          durationMs: head.durationMs,
          ttftMs: head.ttftMs,
          startedAt: head.startedAt,
          completedAt: head.completedAt,
          model: head.model || this.modelName || 'unknown'
        };
      }

      if (metricsInput.durationMs == null && metricsInput.startedAt && metricsInput.completedAt) {
        const delta = Date.parse(metricsInput.completedAt) - Date.parse(metricsInput.startedAt);
        if (Number.isFinite(delta) && delta > 0) metricsInput.durationMs = delta;
      }

      const limit = resolveContextLimit(metricsInput.model);
      const decodeMs = (metricsInput.ttftMs != null && metricsInput.durationMs != null && metricsInput.durationMs > metricsInput.ttftMs)
        ? metricsInput.durationMs - metricsInput.ttftMs
        : metricsInput.durationMs;

      const tokPerSec = (metricsInput.outputTokens > 0 && decodeMs > 0)
        ? Math.round((metricsInput.outputTokens * 10000) / decodeMs) / 10
        : null;

      // In ZCode rollout logs, inputTokens already includes cacheReadTokens.
      const cacheHitRate = (metricsInput.inputTokens > 0 && metricsInput.cacheReadTokens != null)
        ? Math.min(100, Math.round((metricsInput.cacheReadTokens * 1000) / metricsInput.inputTokens) / 10)
        : null;

      const contextUsagePercent = (metricsInput.totalTokens != null && limit > 0)
        ? Math.min(100, Math.round((metricsInput.totalTokens * 1000) / limit) / 10)
        : null;

      const turn = {
        step: 1,
        timestamp: metricsInput.completedAt || new Date().toISOString(),
        model: metricsInput.model,
        latencyMs: metricsInput.durationMs,
        ttftMs: metricsInput.ttftMs,
        outputTokens: metricsInput.outputTokens,
        inputTokens: metricsInput.inputTokens,
        cacheReadTokens: metricsInput.cacheReadTokens,
        totalTokens: metricsInput.totalTokens,
        tokPerSec,
        cacheHitRate,
        contextUsagePercent,
        contextLimit: limit
      };

      this.history = [turn];
      return this.aggregateMetrics([turn], 'zcode', filePath);
    } catch {
      return this.emptyMetrics('zcode');
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }

  extractUsageFromTail(text) {
    const lastNum = (key) => {
      const m = text.match(new RegExp(`"${key}":\\s*(\\d+)`, 'g'));
      if (!m) return null;
      const last = m[m.length - 1].match(/:\s*(\d+)/);
      return last ? Number(last[1]) : null;
    };
    let inputTokens = lastNum('inputTokens');
    let outputTokens = lastNum('outputTokens');
    let cacheReadTokens = lastNum('cacheReadTokens');
    if (inputTokens == null) inputTokens = lastNum('input_tokens');
    if (outputTokens == null) outputTokens = lastNum('output_tokens');
    if (cacheReadTokens == null) cacheReadTokens = lastNum('cache_read_input_tokens');
    if (inputTokens == null || outputTokens == null) return null;
    const totalTokens = lastNum('totalTokens') != null ? lastNum('totalTokens') : (inputTokens + outputTokens);
    return { inputTokens, outputTokens, cacheReadTokens, totalTokens };
  }

  findRecordHead(fd, size, from) {
    const floor = Math.max(0, from - SCAN_MAX);
    let end = Math.min(from, size);
    try {
      while (end > floor) {
        const start = Math.max(floor, end - SCAN_STEP);
        const chunk = readRangeSync(fd, start, end - start).toString('latin1');
        const idx = chunk.lastIndexOf(RECORD_START);
        if (idx >= 0) return start + idx + 1;
        const bare = chunk.lastIndexOf('{"completedAt"');
        if (bare >= 0) return start + bare;
        end = start;
      }
    } catch {}
    return -1;
  }

  readRecordHead(fd, offset) {
    const head = readRangeSync(fd, offset, HEAD_BYTES).toString('utf8');
    const pick = (re) => {
      const m = head.match(re);
      return m ? m[1] : null;
    };
    const dur = pick(/"durationMs":\s*(\d+)/);
    const ttft = pick(/"timeToFirstContentMs":\s*(\d+)/);
    return {
      durationMs: dur != null ? Number(dur) : null,
      ttftMs: ttft != null ? Number(ttft) : null,
      completedAt: pick(/"completedAt":"([^"]+)"/),
      startedAt: pick(/"startedAt":"([^"]+)"/),
      model: pick(/"modelId":"([^"]+)"/) || ''
    };
  }

  aggregateMetrics(turns, platform, sourcePath) {
    const latest = turns[turns.length - 1];
    const latencies = turns.map((t) => t.latencyMs).filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
    const speeds = turns.map((t) => t.tokPerSec).filter((v) => v != null && Number.isFinite(v));
    const caches = turns.map((t) => t.cacheHitRate).filter((v) => v != null && Number.isFinite(v));

    const avg = (arr) => arr.length > 0
      ? parseFloat((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1))
      : null;

    return {
      hasData: true,
      platform,
      sourcePath,
      model: latest.model || this.modelName || 'unknown',
      contextLimit: latest.contextLimit,
      totalTurns: turns.length,
      current: {
        latencyMs: latest.latencyMs,
        ttftMs: latest.ttftMs,
        tokPerSec: latest.tokPerSec,
        contextUsagePercent: latest.contextUsagePercent,
        cacheHitRate: latest.cacheHitRate,
        currentTokens: latest.totalTokens,
        inputTokens: latest.inputTokens,
        cacheReadTokens: latest.cacheReadTokens,
        outputTokens: latest.outputTokens
      },
      average: {
        latencyMs: avg(latencies) != null ? Math.round(avg(latencies)) : null,
        tokPerSec: avg(speeds),
        cacheHitRate: avg(caches)
      },
      percentiles: {
        latencyP50Ms: percentile(latencies, 50),
        latencyP95Ms: percentile(latencies, 95),
        peakTokPerSec: speeds.length > 0 ? Math.max(...speeds) : null
      },
      history: turns.slice(-10)
    };
  }

  emptyMetrics(platform = 'universal', model = null) {
    const resolvedModel = model || this.modelName || 'unknown';
    return {
      hasData: false,
      platform,
      sourcePath: null,
      model: resolvedModel,
      contextLimit: resolveContextLimit(resolvedModel),
      totalTurns: 0,
      current: {
        latencyMs: null,
        ttftMs: null,
        tokPerSec: null,
        contextUsagePercent: null,
        cacheHitRate: null,
        currentTokens: null,
        inputTokens: null,
        cacheReadTokens: null,
        outputTokens: null
      },
      average: {
        latencyMs: null,
        tokPerSec: null,
        cacheHitRate: null
      },
      percentiles: {
        latencyP50Ms: null,
        latencyP95Ms: null,
        peakTokPerSec: null
      },
      history: []
    };
  }
}

module.exports = TelemetryEngine;
module.exports.resolveContextLimit = resolveContextLimit;

if (require.main === module) {
  const engine = new TelemetryEngine();
  const metrics = engine.analyze();
  console.log(JSON.stringify(metrics, null, 2));
}
