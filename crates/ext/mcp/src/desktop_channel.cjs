// The host injects this module into a reviewed offline snapshot. Keep desktop
// replies out of the provider's MCP request stream.
'use strict';
const { createInterface } = require('node:readline');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const { AsyncLocalStorage } = require('node:async_hooks');
const invocation = new AsyncLocalStorage();
const input = new PassThrough();
const prefix = '@ash-desktop ';
const workers = new Map();
let next = 0;

function send(id, action, data) {
  process.stderr.write(prefix + JSON.stringify({ id, action, data, call: invocation.getStore() }) + '\n');
}

function open(action) {
  const id = ++next;
  const worker = new EventEmitter();
  worker.stdout = new PassThrough();
  worker.stderr = new PassThrough();
  worker.stdin = new EventEmitter();
  worker.stdin.write = line => send(id, 'write', JSON.parse(line));
  worker.kill = () => {
    if (workers.delete(id)) send(id, 'close');
    worker.stdout.end();
    worker.emit('exit');
  };
  workers.set(id, worker);
  send(id, action);
  return worker;
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('close', () => input.end());
lines.on('line', line => {
  if (!line.startsWith(prefix)) {
    return invocation.run(JSON.parse(line).id, () => input.write(line + '\n'));
  }
  const { id, data } = JSON.parse(line.slice(prefix.length));
  const worker = workers.get(id);
  if (!worker) return;
  if (data === null) return worker.kill();
  worker.stdout.write(JSON.stringify(data) + '\n');
});

exports.input = input;
exports.open = () => open('open');
exports.probe = () => new Promise(resolve => {
  const probe = open('probe');
  let installed = false;
  probe.stdout.on('data', chunk => { installed = chunk.toString().trim() === 'true'; });
  const timer = setTimeout(() => probe.kill(), 5000);
  probe.once('exit', () => {
    clearTimeout(timer);
    resolve(installed);
  });
});
