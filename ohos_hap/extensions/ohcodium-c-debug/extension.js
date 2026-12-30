'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { compile, findTool } = require('./toolchain');

const type = 'ohcodium-c';
const launch = { name: 'HarmonyOS C (LLDB)', type, request: 'launch' };
const builds = new Map();

async function cleanup(program) {
  const directory = builds.get(program);
  if (directory) {
    builds.delete(program);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel('HarmonyOS C');
  const settings = () => vscode.workspace.getConfiguration('ohcodium.c');

  function report(error) {
    output.appendLine(error.stderr || error.message);
    output.show(true);
    vscode.window.showErrorMessage(error.stderr ? '编译失败，请查看 HarmonyOS C 输出。' : error.message);
  }

  async function buildFile(uri) {
    if (!vscode.workspace.isTrusted) {
      throw new Error('请先确认此工作区可信，再运行 C 程序。');
    }
    // A title button can belong to a different editor group than the focused one.
    const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
    if (doc?.uri.scheme !== 'file' || doc.languageId !== 'c' || !doc.fileName.endsWith('.c')) {
      throw new Error('请打开一个本地 .c 文件，或在 launch.json 中指定 program。');
    }
    if (doc.isDirty && !await doc.save()) {
      return;
    }
    const compiler = await findTool('compiler', settings().get('compilerPath'));
    output.clear();
    output.appendLine(`${compiler} -g -O0 ${doc.fileName}`);
    const result = await compile(compiler, doc.fileName, context.globalStorageUri.fsPath);
    builds.set(result.program, result.directory);
    if (result.stderr) {
      output.appendLine(result.stderr);
    }
    return { program: result.program, cwd: path.dirname(doc.fileName), document: doc };
  }

  async function runFile(uri, debug) {
    let build;
    try {
      build = await buildFile(uri);
      if (!build) return;
      const { program, cwd, document } = build;
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      if (debug) {
        const started = await vscode.debug.startDebugging(folder, { ...launch, program, cwd });
        if (!started) await cleanup(program);
      } else {
        // ProcessExecution preserves spaces and non-ASCII paths, and gives scanf a real terminal.
        const task = new vscode.Task(
          { type, program }, folder || vscode.TaskScope.Global, path.basename(document.fileName),
          'HarmonyOS C', new vscode.ProcessExecution(program, [], { cwd }), []
        );
        task.presentationOptions = {
          reveal: vscode.TaskRevealKind.Always, focus: true, clear: true, echo: false,
          panel: vscode.TaskPanelKind.Shared
        };
        await vscode.tasks.executeTask(task);
      }
    } catch (error) {
      if (build) await cleanup(build.program);
      report(error);
    }
  }

  context.subscriptions.push(
    output,
    vscode.commands.registerCommand('ohcodium.cDebug.run', uri => runFile(uri, false)),
    vscode.commands.registerCommand('ohcodium.cDebug.start', uri => runFile(uri, true)),
    vscode.tasks.onDidEndTask(({ execution }) => {
      const task = execution.task;
      if (task.definition.type === type && task.execution instanceof vscode.ProcessExecution) {
        return cleanup(task.execution.process);
      }
    }),
    vscode.debug.registerDebugConfigurationProvider(type, {
      resolveDebugConfiguration(_folder, config) {
        return { ...launch, ...config };
      },
      async resolveDebugConfigurationWithSubstitutedVariables(folder, config, token) {
        if (!vscode.workspace.isTrusted || token?.isCancellationRequested) return;
        try {
          if (config.program) {
            const base = folder?.uri.fsPath || config.cwd;
            if (!path.isAbsolute(config.program) && !base) {
              throw new Error('请使用可执行文件的绝对路径或打开项目文件夹。');
            }
            config.program = path.resolve(base || '', config.program);
            config.cwd ||= path.dirname(config.program);
            return config;
          }
          const result = await buildFile();
          if (!result) return;
          if (token?.isCancellationRequested) {
            await cleanup(result.program);
            return;
          }
          return { ...config, program: result.program, cwd: config.cwd || result.cwd };
        } catch (error) {
          report(error);
          return undefined;
        }
      }
    }),
    vscode.debug.registerDebugAdapterDescriptorFactory(type, {
      async createDebugAdapterDescriptor(session) {
        try {
          const adapter = await findTool('adapter', settings().get('adapterPath'));
          return new vscode.DebugAdapterExecutable(adapter);
        } catch (error) {
          await cleanup(session.configuration.program);
          throw error;
        }
      }
    }),
    vscode.debug.onDidTerminateDebugSession(session => {
      if (session.type === type) {
        return cleanup(session.configuration.program);
      }
    })
  );
}

function deactivate() {
  return Promise.all(Array.from(builds.keys(), cleanup));
}

module.exports = { activate, deactivate };
