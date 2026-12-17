#!/usr/bin/env node
/**
 * Diagnostic runner for Universal Telemetry HUD
 * Flags:
 *   --status-bar   Single-line DeepSeek-Harness-style status strip
 *   --compact      Compact <= 40-char ZCode composer.status strip
 *   --json         Machine-readable JSON telemetry
 *   --html         HTML HUD rendered in Terminal font
 *   --platform <antigravity|zcode>
 *   --transcript <path>
 */

'use strict';

const TelemetryEngine = require('./telemetry-engine');
const HudRenderer = require('./hud-renderer');

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

function run() {
  const args = process.argv.slice(2);
  const platform = getArgValue(args, '--platform');
  const transcriptPath = getArgValue(args, '--transcript');
  const sessionId = getArgValue(args, '--session');
  const conversationId = getArgValue(args, '--conversation');

  const engine = new TelemetryEngine();
  const renderer = new HudRenderer({ fontFamily: 'Terminal' });
  const metrics = engine.analyze({ platform, transcriptPath, sessionId, conversationId });

  if (args.includes('--status-bar')) {
    console.log(renderer.renderStatusBar(metrics));
    return;
  }

  if (args.includes('--compact')) {
    console.log(renderer.renderCompactSlot(metrics));
    return;
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify(metrics, null, 2));
    return;
  }

  if (args.includes('--html')) {
    console.log(renderer.renderHtmlHud(metrics));
    return;
  }

  console.log(renderer.renderTerminalBox(metrics));
}

run();
