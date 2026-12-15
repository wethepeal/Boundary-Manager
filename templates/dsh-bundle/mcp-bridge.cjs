'use strict';
// Boundary Manager MCP stdio bridge.
// DSH starts this script over stdio, and it forwards each JSON-RPC message to the
// local bmd /mcp endpoint. Port and bearer token are rediscovered from
// <dataDir>/runtime.json on every request, so random ports and token rotation
// need no bundle rebuild.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function resolveDataDir(env) {
  const source = env || process.env;
  if (typeof source.BM_DATA_DIR === 'string' && source.BM_DATA_DIR.trim() !== '') {
    return path.resolve(source.BM_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const base = source.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'BoundaryManager');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'BoundaryManager');
  }
  const base = source.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'BoundaryManager');
}

function readRuntime(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'runtime.json'), 'utf8'));
    if (
      parsed !== null &&
      typeof parsed === 'object' &&
      typeof parsed.port === 'number' &&
      Number.isInteger(parsed.port) &&
      parsed.port > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token !== ''
    ) {
      return { port: parsed.port, token: parsed.token };
    }
  } catch {
    // daemon not running or runtime.json missing
  }
  return undefined;
}

function createBridge(options) {
  const opts = options || {};
  const input = opts.input || process.stdin;
  const output = opts.output || process.stdout;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const env = opts.env || process.env;
  const dataDir = opts.dataDir || resolveDataDir(env);
  let buffer = '';
  let queue = Promise.resolve();

  const writeLine = (value) => {
    output.write(`${JSON.stringify(value)}\n`);
  };

  const handleLine = async (rawLine) => {
    const text = rawLine.trim();
    if (text === '') return;
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const isArray = Array.isArray(message);
    const hasId =
      !isArray &&
      message !== null &&
      typeof message === 'object' &&
      Object.prototype.hasOwnProperty.call(message, 'id');
    const id = hasId ? message.id : null;
    const runtime = readRuntime(dataDir);
    if (runtime === undefined) {
      if (hasId) {
        writeLine({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'Boundary Manager daemon runtime not found; start bmd' },
        });
      }
      return;
    }
    let response;
    try {
      response = await fetchImpl(`http://127.0.0.1:${runtime.port}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runtime.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: text,
      });
    } catch {
      if (hasId) {
        writeLine({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'Boundary Manager daemon unreachable' },
        });
      }
      return;
    }
    let responseText = '';
    try {
      responseText = await response.text();
    } catch {
      responseText = '';
    }
    if (!response.ok) {
      if (hasId) {
        writeLine({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: `Boundary Manager daemon returned HTTP ${response.status}`,
          },
        });
      }
      return;
    }
    if (responseText.trim() === '') return;
    output.write(responseText.endsWith('\n') ? responseText : `${responseText}\n`);
  };

  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      queue = queue.then(() => handleLine(line)).catch(() => {});
      index = buffer.indexOf('\n');
    }
  });
  input.on('end', () => {
    if (buffer.trim() !== '') {
      const line = buffer;
      buffer = '';
      queue = queue.then(() => handleLine(line)).catch(() => {});
    }
  });

  return {
    flush: () => queue,
  };
}

if (require.main === module) {
  createBridge();
}

module.exports = { createBridge, readRuntime, resolveDataDir };
