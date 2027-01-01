import json
from functools import partial
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from build.desktop.package_runtime import build_desktop_runtime
from build.lib.cloud_device import cloud_device_binary
from build.lib.package import (
    build_package_directory,
    file_sha256,
    system_signing_artifacts,
    validate_package_directory,
)
from build.lib.package_test_support import create_runtime_package
from build.lib.targets import target_spec


class CloudDevicePackageTests(unittest.TestCase):
    def test_desktop_carries_verified_helper_and_includes_it_in_signing(self):
        for target in ("x86_64-pc-windows-msvc", "aarch64-apple-darwin"):
            with self.subTest(target=target), tempfile.TemporaryDirectory() as tmp:
                root, spec = Path(tmp), target_spec(target)
                helper = root / ("ash-cloud" + spec.executable_suffix)
                helper.write_bytes(b"test-device-helper")
                helper.chmod(0o755)
                with patch.dict("os.environ", ASH_CLOUD_DEVICE_BIN=str(helper)):
                    client = cloud_device_binary(root, spec)
                with patch(
                    "build.lib.package_test_support.build_package_directory",
                    partial(build_package_directory, cloud_device_binary=client),
                ):
                    source = create_runtime_package(
                        root, target, media_distribution="bundled"
                    )
                with patch("build.desktop.package_runtime.stage_agent_tools"):
                    output = build_desktop_runtime(source, root / "desktop", "44.4.5")
                staged = output / "bin" / ("ash-cloud-device" + spec.executable_suffix)
                metadata = json.loads((output / "ash-package.json").read_bytes())
                self.assertEqual(
                    metadata["components"]["cloudDevice"]["binarySha256"],
                    file_sha256(helper),
                )
                self.assertEqual(
                    system_signing_artifacts(output, spec)["cloudDevice"], staged
                )
                staged.write_bytes(b"replaced")
                with self.assertRaises(RuntimeError):
                    validate_package_directory(output, spec)
