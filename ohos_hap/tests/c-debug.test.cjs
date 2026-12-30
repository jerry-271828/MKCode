'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { compile, findTool } = require('../extensions/ohcodium-c-debug/toolchain');

test('the debugger contributes C breakpoints and works independently of other extensions', () => {
  const manifest = require('../extensions/ohcodium-c-debug/package.json');
  const [debuggerSpec] = manifest.contributes.debuggers;
  assert.ok(manifest.contributes.breakpoints.some(b => b.language === 'c'));
  assert.ok(debuggerSpec.languages.includes('c'));
  assert.equal(debuggerSpec.initialConfigurations[0].type, debuggerSpec.type);
  assert.ok(manifest.activationEvents.includes('onDebugResolve:' + debuggerSpec.type));
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
  assert.equal(manifest.extensionDependencies, undefined);
});

test('explicit compiler errors do not silently fall back to a different tool', async () => {
  await assert.rejects(findTool('compiler', 'relative/gcc'), /compilerPath/);
  await assert.rejects(findTool('adapter', '/nonexistent/lldb-vscode'), /adapterPath/);
});

test('failed compilation cleans only its own temporary directory', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ohcodium-failure-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'keep.c');
  await fs.writeFile(source, 'int main(');
  await assert.rejects(compile(path.join(dir, 'missing-compiler'), source, dir), { code: 'ENOENT' });
  assert.deepEqual(await fs.readdir(dir), ['keep.c']);
});

// A small DAP client for the SDK's real stdio adapter. Responses and events
// can arrive in either order, including before the corresponding await.
function connect(adapter, t) {
  const child = spawn(adapter, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  let bytes = Buffer.alloc(0);
  let sequence = 0;
  let stderr = '';
  const pending = new Map();
  const queued = new Map();
  const output = [];
  child.stderr.on('data', data => { stderr += data; });
  child.on('error', fail);
  child.on('close', code => fail(new Error('LLDB exit ' + code + ' ' + stderr)));
  function fail(error) {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }
  t.after(() => {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  });
  child.stdout.on('data', data => {
    bytes = Buffer.concat([bytes, data]);
    while (bytes.length) {
      const end = bytes.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(bytes.toString('ascii', 0, end))[1]);
      const size = end + 4 + length;
      if (bytes.length < size) return;
      const message = JSON.parse(bytes.toString('utf8', end + 4, size));
      bytes = bytes.subarray(size);
      const key = message.type === 'response' ? message.request_seq : message.event;
      if (key === 'output') output.push(message.body.output);
      const entry = pending.get(key);
      if (entry) {
        pending.delete(key);
        entry.resolve(message);
      } else if (['initialized', 'stopped', 'exited', 'terminated'].includes(key)) {
        if (!queued.has(key)) queued.set(key, []);
        queued.get(key).push(message);
      }
    }
  });
  async function receive(key) {
    if (queued.get(key)?.length) return queued.get(key).shift().body;
    let timer;
    try {
      const message = await new Promise((resolve, reject) => {
        pending.set(key, { resolve, reject });
        timer = setTimeout(() => reject(new Error('Timeout waiting for ' + key + ' ' + stderr + output.join(''))), 15000);
      });
      assert.notEqual(message.success, false, message.message || JSON.stringify(message));
      return message.body;
    } finally {
      clearTimeout(timer);
      pending.delete(key);
    }
  }
  function request(command, args = {}) {
    const seq = ++sequence;
    const body = JSON.stringify({ type: 'request', seq, command, arguments: args });
    const response = receive(seq);
    child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
    return response;
  }
  return { request, receive, output };
}

test('C file compiles and stops, steps and exits via LLDB DAP', {
  skip: process.platform !== 'openharmony', timeout: 60000
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'C 调试 '));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'sum and double.c');
  await fs.writeFile(source, [
    '#include <stdio.h>', 'int main(void) {', '  int a = 13;', '  int b = 7;',
    '  int result = a + b;', '  result *= 2;', '  printf("result=%d\\n", result);',
    '  return result != 40;', '}', ''
  ].join('\n'));
  const compiler = await findTool('compiler');
  const adapter = await findTool('adapter');
  const { program } = await compile(compiler, source, dir);
  const { request, receive, output } = connect(adapter, t);
  await request('initialize', {
    adapterID: 'ohcodium-c', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path'
  });
  await request('launch', { program, cwd: dir, stopOnEntry: false });
  await receive('initialized');
  const bp = await request('setBreakpoints', { source: { path: source }, breakpoints: [{ line: 5 }] });
  assert.equal(bp.breakpoints[0].verified, true);
  await request('configurationDone');

  async function stopped(line) {
    const { threadId, reason } = await receive('stopped');
    const trace = await request('stackTrace', { threadId, startFrame: 0, levels: 1 });
    const frame = trace.stackFrames[0];
    assert.equal(frame.line, line);
    assert.equal(frame.source.path, source);
    const { scopes } = await request('scopes', { frameId: frame.id });
    const locals = scopes.find(s => s.name === 'Locals') || scopes[0];
    const { variables } = await request('variables', { variablesReference: locals.variablesReference });
    const values = Object.fromEntries(variables.map(v => [v.name, v.value]));
    t.diagnostic(JSON.stringify({ reason, line, values: line === 5 ? { a: values.a, b: values.b } : values }));
    return { threadId, values };
  }

  const first = await stopped(5);
  assert.equal(first.values.a, '13');
  assert.equal(first.values.b, '7');
  await request('next', { threadId: first.threadId });
  const next = await stopped(6);
  assert.equal(next.values.result, '20');
  await request('continue', { threadId: next.threadId });
  assert.equal((await receive('exited')).exitCode, 0);
  await receive('terminated');
  assert.match(output.join(''), /result=40/);
  await request('disconnect');
});
