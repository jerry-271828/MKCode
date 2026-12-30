"""Include private HNPs and the C debugger before Hvigor signs the desktop HAP."""

import argparse
import base64
import hashlib
import json
import os
import shutil
import subprocess
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, is_zipfile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "electron/build/default/outputs/default"
APP = "resources/resfile/resources/app/"
DEBUGGER = "extensions/ohcodium-c-debug"
HNP_NAMES = ("electron.hnp", "rg.hnp", "unzip.hnp")


def packer_command():
    candidates = []
    for key in ("OHCODIUM_SDK_HOME", "DEVECO_SDK_HOME", "DEVECO_CLI_CLT_PATH", "COMMAND_LINE_TOOL_PATH", "DEVECO_HOME"):
        if os.environ.get(key):
            base = Path(os.environ[key])
            for sdk in (base / "sdk/default", base / "default", base):
                candidates.append(sdk / "openharmony/toolchains/lib")
    if shutil.which("hdc"):
        candidates.append(Path(shutil.which("hdc")).resolve().parent / "lib")
    for directory in candidates:
        native = directory / "ohos_packing_tool"
        if native.is_file():
            return [native, "pack"]
        jar = directory / "app_packing_tool.jar"
        if jar.is_file():
            return ["java", "-jar", jar]
    raise RuntimeError("找不到 SDK 打包工具，请设置 DEVECO_CLI_CLT_PATH 指向 Command Line Tools 根目录。")


def desktop_files(root):
    for name in HNP_NAMES:
        path = root / "hnp/arm64-v8a" / name
        if not is_zipfile(path):
            raise ValueError(f"{path} 缺失或仍为 LFS 指针，请先执行 git lfs pull。")
        yield path.relative_to(root).as_posix(), path
    for name in ("extension.js", "toolchain.js", "package.json", "package.nls.json", "package.nls.zh-cn.json"):
        yield APP + DEBUGGER + "/" + name, root / DEBUGGER / name


def check_hnp_signing(hap, archive):
    """Catch SDK signers which omit HNP binaries. This complements SDK verification."""
    entries = []
    for name in HNP_NAMES:
        path = "hnp/arm64-v8a/" + name
        with ZipFile(BytesIO(archive.read(path))) as hnp:
            previous = len(entries)
            for member in hnp.namelist():
                with hnp.open(member) as file:
                    if file.read(4) == b"\x7fELF":
                        entries.append((path + "!/" + member).encode())
            if len(entries) == previous:
                raise ValueError(f"{name} 中未找到原生可执行文件")
    # HAP code sign records immediately precede the ZIP central directory.
    # Require the nested entry names, which do not occur in a plain ZIP listing.
    with hap.open("rb") as stream:
        length = min(archive.start_dir, 16 * 1024 * 1024)
        stream.seek(archive.start_dir - length)
        records = stream.read(length)
    missing = [item.decode() for item in entries if item not in records]
    if missing:
        raise ValueError(f"缺少 HNP 代码签名条目 {missing}，请检查 SDK 签名工具版本。")
    print(f"已找到 {len(entries)} 个 HNP 代码签名条目")


def check(hap, require_app=True):
    with ZipFile(hap) as archive:
        names = set(archive.namelist())
        if len(names) != len(archive.infolist()):
            raise ValueError("HAP 包含重复路径")
        module = json.loads(archive.read("module.json"))["module"]
        declared = {item["package"] for item in module["hnpPackages"] if item["type"] == "private"}
        if not set(HNP_NAMES) <= declared:
            raise ValueError("HNP 声明不完整")
        required = {"hnp/arm64-v8a/" + name for name in HNP_NAMES}
        required.update(("libs/arm64-v8a/libelectron.so", "ets/modules.abc"))
        if require_app:
            required.update(APP + item for item in (
                "package.json", "product.json", "out/main.js", "out/vs/workbench/workbench.desktop.main.js",
                "out/vs/workbench/api/node/extensionHostProcess.js",
                "out/vs/workbench/api/worker/extensionHostWorkerMain.js",
                "node_modules/node-pty/lib/utils.js", DEBUGGER + "/package.json",
                DEBUGGER + "/extension.js", DEBUGGER + "/toolchain.js",
            ))
        missing = required - names
        if missing:
            raise ValueError(f"HAP 缺少必要文件 {sorted(missing)}")
        with archive.open("libs/arm64-v8a/libelectron.so") as binary:
            if binary.read(4) != b"\x7fELF":
                raise ValueError("libelectron.so 不是 ELF，请先执行 git lfs pull。")
        if require_app:
            product = json.loads(archive.read(APP + "product.json"))
            print(product["nameLong"], product["version"], product["extensionsGallery"]["serviceUrl"])
            if not product.get("checksums"):
                raise ValueError("product.json 缺少编辑器文件校验值")
            for name, expected in product["checksums"].items():
                actual = hashlib.sha256(archive.read(APP + "out/" + name)).digest()
                if base64.b64encode(actual).decode().rstrip("=") != expected:
                    raise ValueError(f"编辑器文件校验失败 {name}")
            for name, marker in (("out/vs/code/node/cliProcessMain.js", b"openharmony-arm64"),
                                 ("extensions/node_modules/typescript/lib/_tsserver.js", b"openharmony")):
                if marker not in archive.read(APP + name):
                    raise ValueError(f"缺少鸿蒙适配 {name}")
        if hap.name.endswith("-signed.hap"):
            check_hnp_signing(hap, archive)
        bad = archive.testzip()
        if bad:
            raise ValueError(f"HAP 校验失败 {bad}")


def prepare(hap, root=ROOT):
    if not hap.name.endswith("-unsigned.hap"):
        raise ValueError("仅允许在签名前补充桌面资源")
    # Stage a fresh SDK package. Keep Hvigor's output intact on any failure.
    with TemporaryDirectory(dir=hap.parent) as tmp:
        stage = Path(tmp)
        with ZipFile(hap) as original:
            entries = {item.filename: (item.CRC, item.file_size) for item in original.infolist()}
            if len(entries) != len(original.infolist()):
                raise ValueError("HAP 包含重复路径")
            has_app = APP + "package.json" in entries
            additions = {name: path for name, path in desktop_files(root)
                         if has_app or name.startswith("hnp/")}
            if all(name in entries and original.read(name) == path.read_bytes()
                   for name, path in additions.items()):
                check(hap, has_app)
                return
            original.extractall(stage)
        for name, source in additions.items():
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        result = stage / "desktop.hap"
        args = [*packer_command(), "--mode", "hap", "--out-path", result]
        for key, name in (("json", "module.json"), ("ets", "ets"), ("index", "resources.index"),
                          ("resources", "resources"), ("lib", "libs"), ("hnp", "hnp"),
                          ("pack-info", "pack.info"), ("pkg-sdk-info", "pkgSdkInfo.json"),
                          ("pkg-context", "pkgContextInfo.json")):
            if (stage / name).exists():
                args.extend(["--" + key + "-path", stage / name])
        subprocess.run(args, check=True)
        check(result, has_app)
        with ZipFile(result) as packed:
            for name, source in additions.items():
                if packed.read(name) != source.read_bytes():
                    raise ValueError(f"打包后桌面资源不一致 {name}")
            for name, info in entries.items():
                if name not in additions and not name.endswith("/"):
                    item = packed.getinfo(name)
                    if (item.CRC, item.file_size) != info:
                        raise ValueError(f"重新打包时文件发生变化 {name}")
        os.replace(result, hap)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", type=Path, help="只读检查完整 HAP")
    options = parser.parse_args()
    if options.check:
        check(options.check)
    else:
        prepare(OUTPUT / "electron-default-unsigned.hap")
