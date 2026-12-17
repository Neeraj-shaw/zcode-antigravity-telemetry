#!/usr/bin/env node
/**
 * Antigravity Lifecycle Hook (SessionStart / PreInvocation)
 *
 * Strictly emits valid camelCase protojson matching Antigravity's
 * PreInvocationHookResult / SessionStart schema.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const TelemetryEngine = require('../src/telemetry-engine');
const HudRenderer = require('../src/hud-renderer');
const { readStdinJson } = require('./stdin-helper');

function writeSnapshot(metrics) {
  const dataDir = process.env.PLUGIN_DATA;
  const target = dataDir
    ? path.join(dataDir, 'telemetry_cache.json')
    : path.join(__dirname, '..', '.telemetry_cache.json');
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(metrics, null, 2), 'utf8');
  } catch {}
}

async function main() {
  const args = process.argv.slice(2);
  const input = await readStdinJson();

  if (args.includes('--session-start') || input.hookEventName === 'SessionStart') {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  // Run only once at the start of a user turn to preserve prompt prefix cache
  if (input.invocationNum !== undefined && Number(input.invocationNum) !== 0) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  const engine = new TelemetryEngine({ modelName: input.modelName || null });
  const metrics = engine.analyze({
    platform: 'antigravity',
    transcriptPath: input.transcriptPath || null,
    conversationId: input.conversationId || null
  });

  if (!metrics.hasData) {
    process.stdout.write(JSON.stringify({}));
    return;
  }

  writeSnapshot(metrics);

  const renderer = new HudRenderer({ fontFamily: 'Terminal' });
  const statusLine = renderer.renderStatusBar(metrics);

  const result = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `[model-telemetry] Measured previous-turn telemetry (${metrics.model}, ${metrics.totalTurns} turns): ${statusLine}`
        }
      }
    ]
  };
  process.stdout.write(JSON.stringify(result));
}

main().catch(() => {
  process.stdout.write(JSON.stringify({}));
});
