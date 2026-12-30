'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);

// The extension host does not necessarily inherit the login shell's PATH.
async function findTool(kind, configured, env = process.env, home = os.homedir()) {
  const brew = path.join(home, '.harmonybrew');
  const compiler = kind === 'compiler';
  const names = compiler ? ['gcc', 'clang'] : ['lldb-dap', 'lldb-vscode'];
  const dirs = [
    path.join(brew, 'bin'),
    path.join(brew, 'opt/ohos-sdk-native/llvm/bin'),
    path.join(brew, 'opt/ohos-sdk/native/llvm/bin'),
    ...[env.OHOS_NDK_HOME, env.DEVECO_CLI_CLT_PATH && path.join(env.DEVECO_CLI_CLT_PATH, 'sdk/default/openharmony/native')]
      .filter(Boolean).map(dir => path.join(dir, 'llvm/bin')),
    ...(env.PATH || '').split(path.delimiter)
  ].filter(dir => path.isAbsolute(dir));
  const candidates = configured ? [configured] : dirs.flatMap(dir => names.map(name => path.join(dir, name)));
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) {
      continue;
    }
    try {
      if ((await fs.stat(candidate)).isFile()) {
        await fs.access(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // SDK locations vary between Harmonybrew and Command Line Tools.
    }
  }
  throw new Error(`找不到可执行的 ${names.join(' / ')}，请设置 ohcodium.c.${kind}Path。`);
}

async function compile(compiler, source, storage) {
  await fs.mkdir(storage, { recursive: true });
  // A signed output may be immutable. Give each launch its own destination.
  const directory = await fs.mkdtemp(path.join(storage, 'debug-'));
  const program = path.join(directory, 'program');
  try {
    const { stderr } = await run(compiler, ['-g', '-O0', source, '-o', program], {
      cwd: path.dirname(source), timeout: 60000,
      env: { ...process.env, PATH: [path.dirname(compiler), process.env.PATH].filter(Boolean).join(path.delimiter) }
    });
    return { program, directory, stderr };
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { findTool, compile };
