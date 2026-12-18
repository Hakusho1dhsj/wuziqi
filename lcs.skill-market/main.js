'use strict';

const readline = require('readline');
const host = require('./lib/host');
const sources = require('./lib/sources');
const installer = require('./lib/install');
const installed = require('./lib/installed');
const translate = require('./lib/translate');

const handlers = {
  'tools.search': (args) => sources.search(args),
  'tools.detail': (args) => sources.detail(args),
  'tools.install': (args) => installer.install(args),
  'tools.list': () => installed.listInstalled(),
  'tools.remove': (args) => installed.removeInstalled(args),
  'tools.translate': (args) => translate.translate(args && args.text, { to: args && args.to })
};

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function errorText(error) {
  return String((error && error.message) || error).slice(0, 500);
}

function errorCode(error) {
  return (error && typeof error.code === 'string' && error.code) || 'PLUGIN_ERROR';
}

function resolveInvocation(method, params) {
  if (params && typeof params.handler === 'string') {
    const handler = handlers[params.handler];
    if (typeof handler !== 'function') {
      const err = new Error(params.handler);
      err.code = 'HANDLER_NOT_FOUND';
      throw err;
    }
    const args = params.args && typeof params.args === 'object' && !Array.isArray(params.args) ? params.args : {};
    return { handler, args };
  }
  if (typeof handlers[method] === 'function') {
    return { handler: handlers[method], args: params || {} };
  }
  const err = new Error(method);
  err.code = 'METHOD_UNKNOWN';
  throw err;
}

function handleRequest(id, method, params) {
  let invocation;
  try {
    invocation = resolveInvocation(method, params || {});
  } catch (error) {
    send({ jsonrpc: '2.0', id, error: { code: errorCode(error), message: errorText(error) } });
    return;
  }
  Promise.resolve()
    .then(() => invocation.handler(invocation.args))
    .then((result) => send({ jsonrpc: '2.0', id, result: result === undefined ? null : result }))
    .catch((error) => send({
      jsonrpc: '2.0',
      id,
      error: { code: errorCode(error), message: errorText(error) }
    }));
}

function main() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      return;
    }
    if (message.method && message.id !== undefined) {
      handleRequest(message.id, message.method, message.params || {});
    } else if (!message.method && message.id !== undefined) {
      host.handleResponse(message);
    }
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}

if (require.main === module) main();

module.exports = { handlers };
