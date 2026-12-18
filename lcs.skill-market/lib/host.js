'use strict';

const pending = new Map();
let seq = 0;

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function call(method, params, options) {
  const timeoutMs = (options && options.timeout) || 30000;
  const id = 'host-' + (++seq);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) reject(new Error('宿主调用超时: ' + method));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      send({ jsonrpc: '2.0', id, method, params: params || {} });
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

function handleResponse(message) {
  if (message.id === undefined || message.method) return false;
  const slot = pending.get(message.id);
  if (!slot) return false;
  pending.delete(message.id);
  clearTimeout(slot.timer);
  if (message.error) {
    const err = new Error((message.error && message.error.message) || '宿主调用失败');
    if (message.error && message.error.code) err.code = message.error.code;
    slot.reject(err);
  } else {
    slot.resolve(message.result);
  }
  return true;
}

module.exports = { send, call, handleResponse };
