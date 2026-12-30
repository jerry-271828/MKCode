"""Offline regression tests for the desktop HAP packaging step."""

import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase, main, mock
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import package_hap
import prepare_hnp_sdk


class PackagingTest(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.lib = self.root / "sdk/default/openharmony/toolchains/lib"
        self.lib.mkdir(parents=True)
        self.hap = self.root / "electron-default-unsigned.hap"
        self.hnp = self.root / "hnp/arm64-v8a"
        self.hnp.mkdir(parents=True)
        for name in package_hap.HNP_NAMES:
            with ZipFile(self.hnp / name, "w") as archive:
                archive.writestr("package/bin/" + name[:-4], b"\x7fELFtest")

    def test_select_native_or_java_packing_tool(self):
        with mock.patch.dict(os.environ, {"DEVECO_CLI_CLT_PATH": str(self.root)}, clear=True):
            jar = self.lib / "app_packing_tool.jar"
            jar.touch()
            self.assertEqual(package_hap.packer_command(), ["java", "-jar", jar])
            native = self.lib / "ohos_packing_tool"
            native.touch()
            self.assertEqual(package_hap.packer_command(), [native, "pack"])

    def test_reject_lfs_pointers(self):
        (self.hnp / "rg.hnp").write_text("version https://git-lfs.github.com/spec/v1\n")
        with self.assertRaisesRegex(ValueError, "rg.hnp"):
            list(package_hap.desktop_files(self.root))

    def test_refuse_signed_input(self):
        with self.assertRaisesRegex(ValueError, "签名前"):
            package_hap.prepare(self.root / "electron-default-signed.hap", self.root)

    def test_preserve_original_on_packer_failure(self):
        with ZipFile(self.hap, "w") as archive:
            archive.writestr("module.json", "{}")
        original = self.hap.read_bytes()
        with mock.patch.object(package_hap, "packer_command", return_value=["packer"]), \
                mock.patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "packer")):
            with self.assertRaises(subprocess.CalledProcessError):
                package_hap.prepare(self.hap, self.root)
        self.assertEqual(self.hap.read_bytes(), original)

    def test_zip_members_alone_are_not_code_sign_entries(self):
        path = self.root / "electron-default-signed.hap"
        with ZipFile(path, "w") as archive:
            for name in package_hap.HNP_NAMES:
                archive.write(self.hnp / name, "hnp/arm64-v8a/" + name)
        with ZipFile(path) as archive:
            with self.assertRaisesRegex(ValueError, "HNP 代码签名"):
                package_hap.check_hnp_signing(path, archive)

    def test_reject_unknown_signer_without_changing_sdk(self):
        signer = self.lib / "hap-sign-tool"
        signer.write_bytes(b"original")
        jar = self.root / "unverified.jar"
        jar.write_bytes(b"not the pinned signer")
        with self.assertRaisesRegex(ValueError, "不匹配"):
            prepare_hnp_sdk.stage(self.root / "sdk", jar, self.root / "build")
        self.assertEqual(signer.read_bytes(), b"original")
        self.assertFalse((self.root / "build").exists())


if __name__ == "__main__":
    main()
