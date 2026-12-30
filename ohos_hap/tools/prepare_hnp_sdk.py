"""Stage a local SDK for HarmonyOS hosts whose native signer omits HNP entries."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
from tempfile import mkdtemp


# OpenHarmony developtools_hapsigner, commit 24ef0c843d94f68d16975cac42e377f31def48c6.
# Only the OpenHarmony sign-app command needs this newer HNP-aware implementation.
JAR_SHA256 = "9cee965bb292080a0d29fb48450091f5dcc9d010bb18da39175f581ffed7c4f4"
SIGNER = Path("default/openharmony/toolchains/lib/hap-sign-tool")


def stage(sdk, jar, parent):
    sdk = sdk.resolve(strict=True)
    if not (sdk / SIGNER).is_file():
        raise ValueError(f"找不到本机 SDK 的 {SIGNER}")
    if hashlib.sha256(jar.read_bytes()).hexdigest() != JAR_SHA256:
        raise ValueError("hap-sign-tool.jar 与文档指定的 OpenHarmony 发布文件不匹配")
    if not shutil.which("java"):
        raise RuntimeError("请先将 JDK 的 java 命令加入 PATH")
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve().is_relative_to(sdk):
        raise ValueError("请在 SDK 外创建构建目录")
    target = Path(mkdtemp(prefix="sdk-", dir=parent)).resolve()
    # Reuse unmodified SDK components through links, down to the signer folder.
    source, dest = sdk, target
    for component in SIGNER.parts:
        for original in source.iterdir():
            if original.name != component:
                (dest / original.name).symlink_to(original, target_is_directory=original.is_dir())
        source, dest = source / component, dest / component
        if source.is_dir():
            dest.mkdir()
    shutil.copyfile(jar, dest.parent / "ohcodium-hap-sign-tool.jar")
    (dest.parent / "sdk-signer").symlink_to(source)
    # The Java tool and native tool return different verify-profile JSON schemas.
    # Let the installed SDK handle its own profile checks. Credentials stay in Hvigor.
    dest.write_text('''#!/system/bin/sh
if [ "$1" = "sign-app" ]; then
  exec java -Xmx1152m -XX:ActiveProcessorCount=2 -jar "${0%/*}/ohcodium-hap-sign-tool.jar" "$@"
fi
exec "${0%/*}/sdk-signer" "$@"
''', encoding="utf-8")
    dest.chmod(0o700)
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jar", type=Path)
    parser.add_argument("--sdk", type=Path, default=os.environ.get("DEVECO_SDK_HOME"),
                        required=not os.environ.get("DEVECO_SDK_HOME"))
    parser.add_argument("--parent", type=Path, default=Path(__file__).resolve().parents[1] / "build")
    args = parser.parse_args()
    print(stage(args.sdk, args.jar, args.parent))
