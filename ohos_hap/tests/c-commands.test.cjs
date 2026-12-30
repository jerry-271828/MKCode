'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const entry = require.resolve('../extensions/ohcodium-c-debug/extension');
const manifest = require('../extensions/ohcodium-c-debug/package.json');

test('the C editor exposes separate build/run and debug buttons', () => {
  const { commands, menus } = manifest.contributes;
  for (const [command, icon] of [['ohcodium.cDebug.run', '$(play)'], ['ohcodium.cDebug.start', '$(debug-alt)']]) {
    assert.equal(commands.find(item => item.command === command)?.icon, icon);
    const item = menus['editor/title'].find(item => item.command === command);
    assert.match(item.group, /^navigation@/);
    assert.match(item.when, /resourceLangId == c/);
    assert.match(item.when, /resourceScheme == file/);
    assert.match(item.when, /resourceExtname == \.c/);
    assert.ok(menus.commandPalette.some(item => item.command === command));
  }
});

async function host(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'C commands '));
  const commands = new Map();
  const events = { tasks: [], sessions: [], errors: [], saves: 0 };
  const doc = {
    uri: { scheme: 'file', fsPath: path.join(dir, 'test $ 演示.c') },
    languageId: 'c', isDirty: true,
    async save() { events.saves++; return true; }
  };
  doc.fileName = doc.uri.fsPath;
  const vscode = {
    commands: { registerCommand(id, fn) { commands.set(id, fn); } },
    window: {
      activeTextEditor: { document: doc },
      createOutputChannel() { return { clear() {}, appendLine() {}, show() {} }; },
      showErrorMessage(message) { events.errors.push(message); }
    },
    workspace: {
      isTrusted: true, getConfiguration: () => ({ get() {} }),
      async openTextDocument(uri) { assert.equal(uri, doc.uri); return doc; },
      getWorkspaceFolder() { return undefined; }
    },
    TaskScope: { Global: 1 }, TaskRevealKind: { Always: 1 }, TaskPanelKind: { Shared: 1 },
    ProcessExecution: class {
      constructor(process, args, options) { Object.assign(this, { process, args, options }); }
    },
    Task: class {
      constructor(definition, scope, name, source, execution) { Object.assign(this, { definition, scope, name, source, execution }); }
    },
    tasks: {
      onDidEndTask(handler) { events.endTask = handler; },
      executeTask(task) { events.tasks.push(task); }
    },
    debug: {
      startDebugging(_, config) { events.sessions.push(config); return true; },
      registerDebugConfigurationProvider(_, provider) { events.provider = provider; },
      registerDebugAdapterDescriptorFactory(_, factory) { events.factory = factory; },
      onDidTerminateDebugSession(handler) { events.endDebug = handler; }
    },
    DebugAdapterExecutable: class { constructor(command) { this.command = command; } }
  };
  // Simulate only the editor callback surface. The compiler and spawned C process are real.
  const localRequire = createRequire(entry);
  const runtime = { module: { exports: {} }, require: name => name === 'vscode' ? vscode : localRequire(name) };
  vm.runInNewContext(await fs.readFile(entry, 'utf8'), runtime, { filename: entry });
  const extension = runtime.module.exports;
  extension.activate({ subscriptions: [], globalStorageUri: { fsPath: path.join(dir, 'storage') } });
  t.after(async () => {
    await extension.deactivate();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, commands, events, doc, vscode };
}

test('untrusted workspaces, cancelled saves and unsupported files cannot launch', async t => {
  const { commands, events, doc, vscode } = await host(t);
  const run = commands.get('ohcodium.cDebug.run');
  vscode.workspace.isTrusted = false;
  await run();
  assert.equal(events.saves, 0);
  vscode.workspace.isTrusted = true;
  doc.save = async () => false;
  await run();
  doc.languageId = 'javascript';
  await run();
  assert.equal(events.tasks.length, 0);
  assert.equal(events.errors.length, 2);
});

test('title actions compile the selected file, support stdin, and clean up independently',
  { skip: process.platform !== 'openharmony', timeout: 60000 }, async t => {
    const { dir, commands, events, doc, vscode } = await host(t);
    await fs.writeFile(doc.fileName, '#include <stdio.h>\nint main(void){int a; if(scanf("%d", &a)!=1)return 1; printf("%d\\n", a * 2); return 0;}\n');
    vscode.window.activeTextEditor = undefined;
    await commands.get('ohcodium.cDebug.run')(doc.uri);
    await commands.get('ohcodium.cDebug.start')(doc.uri);
    assert.deepEqual(events.errors, []);
    assert.equal(events.saves, 2);
    const [task] = events.tasks;
    const execution = task.execution;
    assert.equal(execution.options.cwd, dir);
    assert.equal(task.presentationOptions.focus, true);
    const result = spawnSync(execution.process, execution.args, { cwd: dir, encoding: 'utf8', input: '21\n' });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '42\n');
    const [debug] = events.sessions;
    assert.equal(debug.type, 'ohcodium-c');
    assert.notEqual(execution.process, debug.program);
    const adapter = await events.factory.createDebugAdapterDescriptor({ configuration: debug });
    assert.match(adapter.command, /lldb-(vscode|dap)$/);
    await events.endTask({ execution: { task } });
    await assert.rejects(fs.access(execution.process));
    await fs.access(debug.program);
    await events.endDebug({ type: debug.type, configuration: debug });
    await assert.rejects(fs.access(debug.program));
    await fs.access(doc.fileName);
  });
