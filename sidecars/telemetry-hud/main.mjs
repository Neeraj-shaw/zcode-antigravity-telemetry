#!/usr/bin/env node
/**
 * Antigravity Sidecar Web Server for Model Telemetry HUD
 *
 * Serves a live auto-refreshing Aux Pane HTML dashboard rendered in the
 * 'Terminal' font, backed by real conversation telemetry from TelemetryEngine.
 */

import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TelemetryEngine = require('../../src/telemetry-engine');
const HudRenderer = require('../../src/hud-renderer');

const BIND_HOST = '127.0.0.1';
const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || '0', 10);
const UI_TOKEN = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '';

const engine = new TelemetryEngine();
const renderer = new HudRenderer({ fontFamily: 'Terminal' });

function getConversationMetrics() {
  const convId = process.env.ANTIGRAVITY_CONVERSATION_ID || null;
  return engine.analyze({ platform: 'antigravity', conversationId: convId });
}

function isAuthorized(req, url) {
  if (req.method === 'GET' || !UI_TOKEN) return true;
  const provided = req.headers['x-sidecar-token'] || url.searchParams.get('token');
  return provided === UI_TOKEN;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT || 80}`);

  if (!isAuthorized(req, url)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/') {
    const metrics = getConversationMetrics();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderer.renderHtmlHud(metrics, { liveApiUrl: '/api/metrics' }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/minimal') {
    const metrics = getConversationMetrics();
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderer.renderMinimalBarHtml(metrics, { liveApiUrl: '/api/metrics' }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/metrics') {
    const metrics = getConversationMetrics();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(metrics));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, BIND_HOST, () => {
  const addr = server.address();
  console.log(`[telemetry-hud sidecar] listening on ${BIND_HOST}:${addr.port}`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
