import json
import tempfile
import unittest
from pathlib import Path

from build.lib.aws_lc import (
    ARTIFACT_ROOT,
    BINDINGS,
    MANIFEST,
    _metadata,
    resolve_aws_lc_cargo_env,
)
from build.lib.targets import TARGETS


class AwsLcArtifactTests(unittest.TestCase):
    def test_accepts_only_the_locked_static_install(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "Cargo.lock").write_text(
                '[[package]]\nname = "aws-lc-sys"\nversion = "0.45.0"\n',
                encoding="utf-8",
            )
            prefix = root / "install"
            for name in [BINDINGS, "include/openssl/base.h", "lib/crypto.lib"]:
                path = prefix / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(name, encoding="utf-8")
            spec = TARGETS["x86_64-pc-windows-msvc"]
            env = {ARTIFACT_ROOT: str(prefix)}
            (prefix / MANIFEST).write_text(
                json.dumps(_metadata(prefix, spec, root)), encoding="utf-8"
            )
            self.assertEqual(resolve_aws_lc_cargo_env(spec, {}, root=root), {})
            self.assertEqual(
                resolve_aws_lc_cargo_env(spec, env, root=root),
                {
                    "AWS_LC_SYS_SYSTEM_DIR": str(prefix),
                    "AWS_LC_SYS_SYSTEM_BINDINGS": str(prefix / BINDINGS),
                    "AWS_LC_SYS_STATIC": "1",
                },
            )
            wrong_target = TARGETS["aarch64-pc-windows-msvc"]
            with self.assertRaisesRegex(ValueError, "hashes, target or Cargo.lock"):
                resolve_aws_lc_cargo_env(wrong_target, env, root=root)
            (prefix / "lib/crypto.lib").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "hashes, target or Cargo.lock"):
                resolve_aws_lc_cargo_env(spec, env, root=root)
