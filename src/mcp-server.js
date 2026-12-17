#!/usr/bin/env node
/**
 * Model Context Protocol (MCP) Server + MCP App for Universal Model Telemetry
 *
 * Supports Antigravity and ZCode over stdio JSON-RPC (2024-11-05):
 * - Tools: get_telemetry_metrics, render_terminal_hud, benchmark_model, analyze_cache_efficiency
 * - MCP App UI resources: ui://telemetry/hud.html, ui://telemetry/status-bar.html
 */

'use strict';

const readline = require('readline');
const TelemetryEngine = require('./telemetry-engine');
const HudRenderer = require('./hud-renderer');

const HUD_RESOURCE_URI = 'ui://telemetry/hud.html';
const BAR_RESOURCE_URI = 'ui://telemetry/status-bar.html';
const MCP_APP_MIME = 'text/html;profile=mcp-app';

const engine = new TelemetryEngine();
const renderer = new HudRenderer({ fontFamily: 'Terminal' });

function sendResponse(id, result, error = null) {
  const response = { jsonrpc: '2.0', id };
  if (error) response.error = error;
  else response.result = result;
  process.stdout.write(JSON.stringify(response) + '\n');
}

function buildBenchmarkAnalysis(metrics) {
  const history = metrics.history || [];
  const speeds = history.map((h) => h.tokPerSec).filter((v) => v != null && Number.isFinite(v));
  const latencies = history.map((h) => h.latencyMs).filter((v) => v != null && Number.isFinite(v));
  const caches = history.map((h) => h.cacheHitRate).filter((v) => v != null && Number.isFinite(v));

  return {
    hasData: metrics.hasData,
    platform: metrics.platform,
    model: metrics.model,
    turnsSampled: history.length,
    totalTurns: metrics.totalTurns,
    avgLatencyMs: metrics.average.latencyMs,
    p50LatencyMs: metrics.percentiles.latencyP50Ms,
    p95LatencyMs: metrics.percentiles.latencyP95Ms,
    minLatencyMs: latencies.length > 0 ? Math.min(...latencies) : null,
    maxLatencyMs: latencies.length > 0 ? Math.max(...latencies) : null,
    avgTokPerSec: metrics.average.tokPerSec,
    peakTokPerSec: metrics.percentiles.peakTokPerSec,
    minTokPerSec: speeds.length > 0 ? Math.min(...speeds) : null,
    sustainedCacheHitRate: metrics.average.cacheHitRate != null ? `${metrics.average.cacheHitRate}%` : null,
    warmupFirstTurnCacheHit: caches.length > 0 ? `${caches[0]}%` : null,
    latestCacheHit: metrics.current.cacheHitRate != null ? `${metrics.current.cacheHitRate}%` : null,
    contextWindowUsed: metrics.current.contextUsagePercent != null ? `${metrics.current.contextUsagePercent}%` : null,
    fontUsed: 'Terminal'
  };
}

function buildCacheAnalysis(metrics) {
  const cur = metrics.current || {};
  const hitRate = cur.cacheHitRate;
  const ctxPct = cur.contextUsagePercent;

  let status = 'NO_DATA';
  if (hitRate != null) {
    status = hitRate >= 75 ? 'OPTIMAL' : hitRate >= 50 ? 'MODERATE' : 'DEGRADED';
  }

  const recommendations = [];
  if (hitRate != null && hitRate < 75) {
    recommendations.push('Move volatile timestamps and per-turn variables after static system rules and tool schemas.');
    recommendations.push('Keep tool declarations in deterministic order to preserve prefix KV cache alignment.');
  } else if (hitRate != null) {
    recommendations.push('Prefix cache alignment is healthy (>= 75% hit rate). Maintain static-first prompt ordering.');
  } else {
    recommendations.push('No completed turns with cache token metrics found yet.');
  }

  if (ctxPct != null && ctxPct >= 60) {
    recommendations.push(`Context utilization is at ${ctxPct}%; consider compacting obsolete tool output to preserve headroom.`);
  }

  return {
    hasData: metrics.hasData,
    platform: metrics.platform,
    model: metrics.model,
    cacheHitRate: hitRate != null ? `${hitRate}%` : null,
    sessionAvgCacheHitRate: metrics.average.cacheHitRate != null ? `${metrics.average.cacheHitRate}%` : null,
    status,
    contextWindowUsed: ctxPct != null ? `${ctxPct}%` : null,
    currentTokens: cur.currentTokens,
    contextLimit: metrics.contextLimit,
    cacheReadTokens: cur.cacheReadTokens,
    inputTokens: cur.inputTokens,
    recommendations,
    fontUsed: 'Terminal'
  };
}

function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    sendResponse(id, {
      protocolVersion: '2024-11-05',
      capabilities: {
        tools: {},
        resources: {}
      },
      serverInfo: {
        name: 'universal-model-telemetry',
        version: '1.1.0'
      }
    });
    return;
  }

  if (method === 'resources/list') {
    sendResponse(id, {
      resources: [
        {
          uri: HUD_RESOURCE_URI,
          name: 'Universal Model Telemetry HUD',
          description: 'Interactive Terminal-font telemetry dashboard showing latency, tok/s, context window %, and cache hit rate.',
          mimeType: MCP_APP_MIME
        },
        {
          uri: BAR_RESOURCE_URI,
          name: 'Minimalist Bottom Telemetry Strip',
          description: 'Compact DeepSeek-Harness-style telemetry strip in Terminal font.',
          mimeType: MCP_APP_MIME
        }
      ]
    });
    return;
  }

  if (method === 'resources/read') {
    const uri = params && params.uri;
    const metrics = engine.analyze();
    if (uri === HUD_RESOURCE_URI) {
      sendResponse(id, {
        contents: [
          {
            uri: HUD_RESOURCE_URI,
            mimeType: MCP_APP_MIME,
            text: renderer.renderHtmlHud(metrics)
          }
        ]
      });
      return;
    }
    if (uri === BAR_RESOURCE_URI) {
      sendResponse(id, {
        contents: [
          {
            uri: BAR_RESOURCE_URI,
            mimeType: MCP_APP_MIME,
            text: renderer.renderMinimalBarHtml(metrics)
          }
        ]
      });
      return;
    }
    sendResponse(id, null, { code: -32602, message: `Unknown resource URI: ${uri}` });
    return;
  }

  if (method === 'tools/list') {
    sendResponse(id, {
      tools: [
        {
          name: 'get_telemetry_metrics',
          description: 'Returns real-time model telemetry from Antigravity or ZCode session logs: latency (ms), tokens per second (tok/s), context window %, and cache hit rate (%).',
          inputSchema: {
            type: 'object',
            properties: {
              platform: { type: 'string', enum: ['antigravity', 'zcode'] },
              modelName: { type: 'string', description: 'Optional model override for context limit lookup' },
              sessionId: { type: 'string' },
              conversationId: { type: 'string' }
            }
          }
        },
        {
          name: 'render_terminal_hud',
          description: 'Renders the Terminal-font telemetry HUD (interactive MCP App, status_bar, ansi_box, or html).',
          _meta: {
            ui: { resourceUri: HUD_RESOURCE_URI },
            'com.google.antigravity/ui': {
              entrypoints: [
                { type: 'aux_pane', title: 'Model Telemetry' }
              ]
            }
          },
          inputSchema: {
            type: 'object',
            properties: {
              format: {
                type: 'string',
                enum: ['status_bar', 'ansi_box', 'html', 'minimal_html'],
                description: 'Output format (default: status_bar)'
              },
              platform: { type: 'string', enum: ['antigravity', 'zcode'] }
            }
          }
        },
        {
          name: 'benchmark_model',
          description: 'Computes real latency percentiles (P50/P95), average and peak tok/s, and cache warmup metrics from recorded turns.',
          inputSchema: {
            type: 'object',
            properties: {
              platform: { type: 'string', enum: ['antigravity', 'zcode'] }
            }
          }
        },
        {
          name: 'analyze_cache_efficiency',
          description: 'Analyzes prompt prefix cache hit rate, context window saturation, and cache invalidation risks.',
          inputSchema: {
            type: 'object',
            properties: {
              platform: { type: 'string', enum: ['antigravity', 'zcode'] }
            }
          }
        }
      ]
    });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params && params.name;
    const args = (params && params.arguments) || {};
    const localEngine = args.modelName ? new TelemetryEngine({ modelName: args.modelName }) : engine;
    const metrics = localEngine.analyze({
      platform: args.platform || null,
      sessionId: args.sessionId || null,
      conversationId: args.conversationId || null
    });

    if (toolName === 'get_telemetry_metrics') {
      sendResponse(id, {
        content: [{ type: 'text', text: JSON.stringify(metrics, null, 2) }],
        structuredContent: metrics
      });
      return;
    }

    if (toolName === 'render_terminal_hud') {
      const format = args.format || 'status_bar';
      let outputText = '';
      if (format === 'ansi_box') outputText = renderer.renderTerminalBox(metrics);
      else if (format === 'html') outputText = renderer.renderHtmlHud(metrics);
      else if (format === 'minimal_html') outputText = renderer.renderMinimalBarHtml(metrics);
      else outputText = renderer.renderStatusBar(metrics);

      sendResponse(id, {
        content: [{ type: 'text', text: outputText }],
        structuredContent: metrics
      });
      return;
    }

    if (toolName === 'benchmark_model') {
      const benchmarkResult = buildBenchmarkAnalysis(metrics);
      sendResponse(id, {
        content: [{ type: 'text', text: JSON.stringify(benchmarkResult, null, 2) }],
        structuredContent: benchmarkResult
      });
      return;
    }

    if (toolName === 'analyze_cache_efficiency') {
      const analysis = buildCacheAnalysis(metrics);
      sendResponse(id, {
        content: [{ type: 'text', text: JSON.stringify(analysis, null, 2) }],
        structuredContent: analysis
      });
      return;
    }

    sendResponse(id, null, { code: -32601, message: `Tool not found: ${toolName}` });
    return;
  }

  if (id !== undefined) {
    sendResponse(id, {});
  }
}

if (require.main === module) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    try {
      handleRequest(JSON.parse(line));
    } catch {}
  });
}

module.exports = { handleRequest, buildBenchmarkAnalysis, buildCacheAnalysis };
