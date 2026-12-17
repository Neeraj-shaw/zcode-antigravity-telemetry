#!/usr/bin/env node
/**
 * ZCode UserPromptSubmit Hook (process hook)
 *
 * Reads the active session's ~/.zcode/cli/rollout/model-io-<session>.jsonl,
 * computes real latency, tok/s, context %, and cache hit %, updates the
 * shared state file, and injects hookSpecificOutput.additionalContext.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const TelemetryEngine = require('../src/telemetry-engine');
const HudRenderer = require('../src/hud-renderer');
const { readStdinJson } = require('./stdin-helper');

const STATE_FILE = process.env.MODEL_TELEMETRY_STATE_FILE
  || path.join(os.homedir(), '.zcode', 'cli', 'telemetry', 'model-telemetry-state.json');

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveState(data) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch {}
}

async function main() {
  const input = await readStdinJson();
  const state = loadState();
  if (state.enabled === false) {
    return;
  }

  const sessionId = input.session_id || input.sessionId || input.conversation_id || '';
  const engine = new TelemetryEngine();
  const metrics = engine.analyze({ platform: 'zcode', sessionId: sessionId || null });

  if (!metrics.hasData) {
    return;
  }

  saveState({
    enabled: true,
    sessionId,
    updatedAt: new Date().toISOString(),
    last: metrics.current,
    model: metrics.model
  });

  const renderer = new HudRenderer({ fontFamily: 'Terminal' });
  const statusLine = renderer.renderStatusBar(metrics);

  const output = {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        `[model-telemetry] Measured telemetry from the previous turn (${metrics.model}): ${statusLine}. ` +
        `Use these exact live values (font: Terminal) if attaching the native status footer.`
    }
  };
  process.stdout.write(JSON.stringify(output));
}

main().catch(() => {});
