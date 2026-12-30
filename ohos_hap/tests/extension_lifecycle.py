"""Exercise a built OHCodium CLI in an isolated, offline user profile."""

import argparse
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def fixture(root, name, version, entry):
    manifest = {
        "publisher": "ohcodium-test", "name": name, "version": version,
        "engines": {"vscode": "^1.90.0"}, "activationEvents": ["onStartupFinished"],
        entry: "./extension.js"
    }
    path = root / f"{name}-{version}.vsix"
    with ZipFile(path, "w") as archive:
        archive.writestr("extension/package.json", json.dumps(manifest))
        archive.writestr("extension/extension.js", "exports.activate = function () {};")
        archive.writestr("extension.vsixmanifest", (
            '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">'
            f'<Metadata><Identity Id="{name}" Version="{version}" Publisher="ohcodium-test" />'
            '</Metadata></PackageManifest>'
        ))
    return path


def exercise(app, root):
    cli = app.resolve() / "out/cli.js"
    if not cli.is_file():
        raise FileNotFoundError(cli)
    # Refuse outgoing TCP within this test only. A self-contained VSIX may
    # still try a best-effort gallery metadata lookup after extraction.
    offline = root / "offline.cjs"
    offline.write_text("""
const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (typeof options === 'number' || options?.port) {
    process.nextTick(() => this.destroy(Object.assign(new Error('Offline test'), {code: 'ENETUNREACH'})));
    return this;
  }
  return connect.apply(this, args);
};
""", encoding="utf-8")
    home = root / "home"
    home.mkdir()
    env = {**os.environ, "HOME": str(home), "XDG_STATE_HOME": str(home / "state"),
           "XDG_CONFIG_HOME": str(home / "config"), "XDG_CACHE_HOME": str(home / "cache")}
    for key in ("VSCODE_PORTABLE", "VSCODE_IPC_HOOK_CLI", "NODE_OPTIONS"):
        env.pop(key, None)
    extensions = root / "extensions"

    def run(*args):
        result = subprocess.run(
            ["node", "--require", offline, cli, "--user-data-dir", root / "user",
             "--extensions-dir", extensions, "--disable-telemetry", "--verbose", *args],
            cwd=root, env=env, capture_output=True, text=True, timeout=60)
        if result.returncode:
            raise RuntimeError((result.stdout + result.stderr)[-2000:])
        return result.stdout + result.stderr

    def expect(*ids):
        log = run("--list-extensions", "--show-versions")
        actual = {line.strip() for line in log.splitlines() if line.startswith("ohcodium-test.")}
        if actual != set(ids):
            raise AssertionError(f"Expected {ids}, got {actual}\n{log[-1000:]}")

    first = fixture(root, "node-example", "1.0.0", "main")
    web = fixture(root, "browser-example", "1.0.0", "browser")
    update = fixture(root, "node-example", "1.1.0", "main")
    run("--install-extension", first, "--install-extension", web, "--force")
    expect("ohcodium-test.node-example@1.0.0", "ohcodium-test.browser-example@1.0.0")
    run("--install-extension", update, "--force")
    expect("ohcodium-test.node-example@1.1.0", "ohcodium-test.browser-example@1.0.0")
    for name in ("node-example", "browser-example"):
        run("--uninstall-extension", "ohcodium-test." + name)
    expect()
    print("Offline VSIX install, rescan, update and uninstall passed (Node and browser manifests).")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path, help="VSCodium resources/app directory")
    with TemporaryDirectory(prefix="ohcodium-test-") as directory:
        exercise(parser.parse_args().app, Path(directory))
