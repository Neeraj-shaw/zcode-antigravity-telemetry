'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const TelemetryEngine = require('../src/telemetry-engine');
const HudRenderer = require('../src/hud-renderer');
const { handleRequest } = require('../src/mcp-server');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'model-telemetry-test-'));
}

test('TelemetryEngine parses Antigravity transcript turns accurately without clamping', () => {
  const tmp = makeTempDir();
  try {
    const transcript = path.join(tmp, 'transcript.jsonl');
    const records = [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-13T10:00:00.000Z', content: 'hi' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-13T10:00:02.000Z',
        model: 'gemini-3.8-flash-high',
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 100
      },
      { step_index: 2, type: 'GENERIC', created_at: '2026-12-13T10:00:03.000Z' },
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-13T10:00:03.500Z',
        model: 'gemini-3.8-flash-high',
        input_tokens: 1000,
        cache_read_tokens: 9000,
        output_tokens: 600
      }
    ];
    fs.writeFileSync(transcript, records.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const engine = new TelemetryEngine();
    const res = engine.analyze({ transcriptPath: transcript });

    assert.equal(res.hasData, true);
    assert.equal(res.platform, 'antigravity');
    assert.equal(res.totalTurns, 2);
    assert.equal(res.current.latencyMs, 500);
    assert.equal(res.current.tokPerSec, 1200);
    assert.equal(res.current.cacheHitRate, 90);
    assert.equal(res.current.currentTokens, 10600);
    assert.equal(res.history[0].tokPerSec, 50); // No fake 250 tok/s minimum clamp!
    assert.equal(res.history[0].cacheHitRate, 80);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TelemetryEngine parses ZCode rollout model-io JSONL including large payloads', () => {
  const tmp = makeTempDir();
  try {
    const rolloutFile = path.join(tmp, 'model-io-sess_test123.jsonl');
    const bigPad = 'x'.repeat(120 * 1024); // > TAIL_BYTES (64KB) so backward head scan triggers
    const rec = {
      completedAt: '2026-12-13T10:05:10.000Z',
      startedAt: '2026-12-13T10:05:08.000Z',
      durationMs: 2000,
      timeToFirstContentMs: 500,
      model: { modelId: 'glm-5.3-flash' },
      request: { padding: bigPad },
      response: {
        usage: {
          inputTokens: 100000,
          outputTokens: 300,
          totalTokens: 100300,
          cacheReadTokens: 80000
        }
      }
    };
    fs.writeFileSync(rolloutFile, JSON.stringify(rec) + '\n');

    const engine = new TelemetryEngine({ rolloutDir: tmp });
    const res = engine.analyze({ platform: 'zcode', sessionId: 'sess_test123' });

    assert.equal(res.hasData, true);
    assert.equal(res.platform, 'zcode');
    assert.equal(res.model, 'glm-5.3-flash');
    assert.equal(res.current.latencyMs, 2000);
    assert.equal(res.current.ttftMs, 500);
    // decodeMs = 2000 - 500 = 1500ms -> 300 / 1.5 = 200 tok/s
    assert.equal(res.current.tokPerSec, 200);
    // ZCode inputTokens includes cacheReadTokens -> 80000 / 100000 = 80%
    assert.equal(res.current.cacheHitRate, 80);
    // glm-5 limit is 200,000 -> 100300 / 200000 = 50.2%
    assert.equal(res.current.contextUsagePercent, 50.2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TelemetryEngine returns honest empty metrics when no files exist', () => {
  const tmp = makeTempDir();
  try {
    const engine = new TelemetryEngine({
      antigravityBrainDir: tmp,
      rolloutDir: tmp
    });
    const res = engine.analyze();
    assert.equal(res.hasData, false);
    assert.equal(res.current.tokPerSec, null);
    assert.equal(res.current.cacheHitRate, null);
    assert.equal(res.current.latencyMs, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HudRenderer strictly respects Terminal font, <=40 char slot limit, <=200 char tooltip, and HTML escaping', () => {
  const renderer = new HudRenderer({ fontFamily: 'Terminal' });
  const metrics = {
    hasData: true,
    platform: 'zcode',
    model: '<script>alert(1)</script>-gemini-3.8-flash-very-long-model-name',
    contextLimit: 1048576,
    totalTurns: 5,
    current: {
      tokPerSec: 1259.4,
      cacheHitRate: 77.2,
      contextUsagePercent: 3.1,
      latencyMs: 142,
      ttftMs: 65,
      currentTokens: 32500
    },
    average: { latencyMs: 200, tokPerSec: 980, cacheHitRate: 75 },
    percentiles: { latencyP50Ms: 180, latencyP95Ms: 300, peakTokPerSec: 1400 }
  };

  const slot = renderer.renderCompactSlot(metrics);
  assert.ok(slot.length <= 40, `Slot exceeded 40 chars: "${slot}" (${slot.length})`);

  const tooltip = renderer.renderSlotTooltip(metrics);
  assert.ok(tooltip.length <= 200, `Tooltip exceeded 200 chars: ${tooltip.length}`);

  const html = renderer.renderHtmlHud(metrics);
  assert.ok(html.includes("font-family: 'Terminal'"));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('1,048,576')); // en-US formatting

  const box = renderer.renderTerminalBox(metrics);
  assert.ok(box.includes('1,048,576'));
});

test('ZCode extension.js activates, subscribes, updates composer.status <= 40 chars, toggles, and cleans up', async () => {
  const ext = require('../extension');
  const updates = [];
  const handlers = {};
  let commandCb = null;

  const mockCtx = {
    log: { info: () => {}, warn: () => {} },
    commands: {
      register: (id, cb) => {
        commandCb = cb;
        return { dispose: () => {} };
      }
    },
    context: {
      get: async () => ({
        sessionId: 'sess_mock_nonexistent',
        model: { providerId: 'google', modelId: 'gemini-3.8-flash', contextWindow: 1048576 },
        estimatedTokens: 31457
      }),
      onDidChange: (cb) => {
        handlers.context = cb;
        return { dispose: () => {} };
      }
    },
    models: {
      onDidGenerate: (cb) => {
        handlers.gen = cb;
        return { dispose: () => {} };
      }
    },
    slots: {
      update: (itemId, patch, scope) => {
        updates.push({ itemId, patch, scope });
      }
    }
  };

  await ext.activate(mockCtx);
  assert.equal(typeof commandCb, 'function');
  assert.ok(typeof handlers.gen === 'function');

  handlers.gen({
    sessionId: 'sess_mock_nonexistent',
    phase: 'streaming',
    outputTokensPerSecond: 1259,
    timeToFirstTokenMs: 65,
    model: { providerId: 'google', modelId: 'gemini-3.8-flash' }
  });

  await new Promise((r) => setTimeout(r, 220));
  assert.ok(updates.length >= 1, 'Expected slots.update calls');
  const last = updates[updates.length - 1];
  assert.equal(last.itemId, 'telemetry-hud');
  assert.equal(last.patch.visible, true);
  assert.ok(last.patch.text.includes('1259 tok/s'));
  assert.ok(last.patch.text.length <= 40);

  ext.deactivate();
});

test('Antigravity and ZCode hooks emit valid JSON contracts on stdin', () => {
  const tmp = makeTempDir();
  try {
    const transcript = path.join(tmp, 'transcript.jsonl');
    fs.writeFileSync(
      transcript,
      [
        JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-13T10:00:00Z' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-13T10:00:01Z',
          model: 'gemini-4-hydrogen-xhigh',
          input_tokens: 1000,
          cache_read_tokens: 9000,
          output_tokens: 500
        })
      ].join('\n')
    );

    const agyHook = path.join(__dirname, '..', 'hooks', 'antigravity-hook.js');
    const outTurn0 = execFileSync(process.execPath, [agyHook], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        transcriptPath: transcript,
        conversationId: 'conv-1',
        modelName: 'gemini-4-hydrogen-xhigh'
      }),
      encoding: 'utf8'
    });
    const parsed0 = JSON.parse(outTurn0);
    assert.ok(Array.isArray(parsed0.injectSteps));
    assert.equal(parsed0.injectSteps.length, 1);
    assert.ok(parsed0.injectSteps[0].systemMessage.systemMessage.includes('500 tok/s'));

    const outTurn1 = execFileSync(process.execPath, [agyHook], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        invocationNum: 1,
        transcriptPath: transcript
      }),
      encoding: 'utf8'
    });
    assert.deepEqual(JSON.parse(outTurn1), {});

    // ZCode hook UserPromptSubmit test (empty session -> empty stdout)
    const zcodeHook = path.join(__dirname, '..', 'hooks', 'zcode-hook.js');
    const stateFile = path.join(tmp, 'state.json');
    const zcodeEmptyOut = execFileSync(process.execPath, [zcodeHook], {
      input: JSON.stringify({ session_id: 'nonexistent-empty-session' }),
      env: { ...process.env, MODEL_TELEMETRY_STATE_FILE: stateFile, MODEL_TELEMETRY_ROLLOUT_DIR: tmp },
      encoding: 'utf8'
    });
    assert.equal(zcodeEmptyOut.trim(), '');

    // ZCode hook UserPromptSubmit test (real rollout -> valid hookSpecificOutput JSON)
    const rolloutPath = path.join(tmp, 'model-io-sess_hook1.jsonl');
    fs.writeFileSync(
      rolloutPath,
      JSON.stringify({
        completedAt: '2026-12-13T10:10:02.000Z',
        durationMs: 1000,
        timeToFirstContentMs: 200,
        model: { modelId: 'glm-5.3-flash' },
        response: { usage: { inputTokens: 10000, outputTokens: 400, totalTokens: 10400, cacheReadTokens: 8000 } }
      }) + '\n'
    );
    const zcodeRealOut = execFileSync(process.execPath, [zcodeHook], {
      input: JSON.stringify({ session_id: 'sess_hook1' }),
      env: { ...process.env, MODEL_TELEMETRY_STATE_FILE: stateFile, MODEL_TELEMETRY_ROLLOUT_DIR: tmp },
      encoding: 'utf8'
    });
    const parsedZcode = JSON.parse(zcodeRealOut);
    assert.equal(parsedZcode.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.ok(parsedZcode.hookSpecificOutput.additionalContext.includes('500 tok/s'));
    assert.ok(parsedZcode.hookSpecificOutput.additionalContext.includes('Cache hit 80%'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Antigravity sidecar server serves live Terminal HUD HTML and /api/metrics', async () => {
  const sidecarEntry = path.join(__dirname, '..', 'sidecars', 'telemetry-hud', 'main.mjs');
  const child = spawn(process.execPath, [sidecarEntry], {
    env: { ...process.env, ANTIGRAVITY_SIDECAR_WEB_PORT: '0', ANTIGRAVITY_SIDECAR_UI_TOKEN: 'secret-tok' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sidecar startup timeout')), 4000);
      child.stdout.on('data', (chunk) => {
        const m = chunk.toString().match(/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const get = (p) => new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}${p}`, (res) => {
        let data = '';
        res.on('data', (d) => { data += d; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }).on('error', reject);
    });

    const htmlResp = await get('/');
    assert.equal(htmlResp.status, 200);
    assert.ok(htmlResp.body.includes("font-family: 'Terminal'"));

    const minResp = await get('/minimal');
    assert.equal(minResp.status, 200);
    assert.ok(minResp.body.includes('telemetry-bottom-strip'));

    const apiResp = await get('/api/metrics');
    assert.equal(apiResp.status, 200);
    const json = JSON.parse(apiResp.body);
    assert.ok('hasData' in json);
  } finally {
    child.kill();
  }
});

test('MCP Server exposes tools, MCP App ui:// resources, and responds to JSON-RPC', () => {
  const responses = [];
  const origWrite = process.stdout.write;
  process.stdout.write = (chunk) => {
    responses.push(JSON.parse(chunk.toString().trim()));
    return true;
  };
  try {
    handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    handleRequest({ jsonrpc: '2.0', id: 2, method: 'resources/list' });
    handleRequest({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://telemetry/hud.html' } });
    handleRequest({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    handleRequest({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'render_terminal_hud', arguments: { format: 'status_bar' } } });
  } finally {
    process.stdout.write = origWrite;
  }

  assert.equal(responses.length, 5);
  assert.ok(responses[0].result.capabilities.resources);
  assert.equal(responses[1].result.resources[0].mimeType, 'text/html;profile=mcp-app');
  assert.ok(responses[2].result.contents[0].text.includes("font-family: 'Terminal'"));
  const hudTool = responses[3].result.tools.find((t) => t.name === 'render_terminal_hud');
  assert.equal(hudTool._meta.ui.resourceUri, 'ui://telemetry/hud.html');
  assert.ok(responses[4].result.content[0].text.includes('tok/s'));
});
