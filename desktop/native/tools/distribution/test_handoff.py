# SPDX-License-Identifier: MIT
"""D665 / SOL-1393-12: the unsigned owner test app crosses from the secret-free build job to the sign job only sealed."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import importlib.util

SPEC = importlib.util.spec_from_file_location('handoff', Path(__file__).with_name('handoff.py'))
handoff = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(handoff)


@unittest.skipUnless(shutil.which('openssl'), 'openssl is on every macOS runner and the Linux CI images')
class SealedHandoff(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keys = tempfile.mkdtemp()
        private = Path(cls.keys) / 'handoff.pem'
        cls.public = handoff.keygen(private)
        cls.private = private.read_text()
        other = Path(cls.keys) / 'other.pem'
        handoff.keygen(other)
        cls.other_private = other.read_text()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.keys)

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.plain = self.dir / 'ModelPlan-arm64-unsigned.zip'
        # Recognisable plaintext: the sealed file must not contain it anywhere.
        self.plain.write_bytes(b'PK\x03\x04owner-test-app-bytes ' * 5000 + os.urandom(1000))
        self.sealed = self.dir / 'handoff.sealed'

    def seal(self):
        handoff.seal(self.plain, self.sealed, self.public)
        return handoff.sha256(self.plain)

    def test_round_trip_gives_back_the_exact_archive(self):
        digest = self.seal()
        out = self.dir / 'opened.zip'
        handoff.open_sealed(self.sealed, out, self.private, digest)
        self.assertEqual(out.read_bytes(), self.plain.read_bytes())

    def test_the_sealed_file_holds_no_plaintext(self):
        self.seal()
        data = self.sealed.read_bytes()
        self.assertNotIn(b'owner-test-app-bytes', data)
        self.assertNotIn(b'PK\x03\x04', data[:64])

    def test_every_seal_uses_a_fresh_key(self):
        self.seal()
        first = self.sealed.read_bytes()
        self.sealed.unlink()
        self.seal()
        self.assertNotEqual(first, self.sealed.read_bytes())

    def test_a_changed_byte_anywhere_is_refused_and_nothing_is_written(self):
        digest = self.seal()
        data = self.sealed.read_bytes()
        for offset in (len(handoff.MAGIC) + 5, len(data) // 2, len(data) - 40, len(data) - 1):
            with self.subTest(offset=offset):
                bad = bytearray(data); bad[offset] ^= 1
                self.sealed.write_bytes(bytes(bad))
                out = self.dir / f'opened-{offset}.zip'
                with self.assertRaises(handoff.HandoffError):
                    handoff.open_sealed(self.sealed, out, self.private, digest)
                self.assertFalse(out.exists())

    def test_another_key_cannot_open_it(self):
        digest = self.seal()
        with self.assertRaises(handoff.HandoffError):
            handoff.open_sealed(self.sealed, self.dir / 'opened.zip', self.other_private, digest)
        self.assertFalse((self.dir / 'opened.zip').exists())

    def test_the_archive_must_be_the_build_jobs(self):
        self.seal()
        with self.assertRaises(handoff.HandoffError):
            handoff.open_sealed(self.sealed, self.dir / 'opened.zip', self.private, '0' * 64)
        self.assertFalse((self.dir / 'opened.zip').exists())

    def test_missing_or_malformed_keys_fail_closed(self):
        for public in ('', 'not a key', self.private):
            with self.subTest(public=public[:20]):
                with self.assertRaises(handoff.HandoffError):
                    handoff.seal(self.plain, self.dir / 'x.sealed', public)
                self.assertFalse((self.dir / 'x.sealed').exists())
        digest = self.seal()
        for private in ('', self.public):
            with self.subTest(private=private[:20]):
                with self.assertRaises(handoff.HandoffError):
                    handoff.open_sealed(self.sealed, self.dir / 'opened.zip', private, digest)

    def test_existing_outputs_are_never_overwritten(self):
        digest = self.seal()
        with self.assertRaises(handoff.HandoffError):
            handoff.seal(self.plain, self.sealed, self.public)
        out = self.dir / 'opened.zip'; out.write_bytes(b'x')
        with self.assertRaises(handoff.HandoffError):
            handoff.open_sealed(self.sealed, out, self.private, digest)
        self.assertEqual(out.read_bytes(), b'x')

    def test_the_cli_reads_keys_from_the_environment_only_and_never_prints_them(self):
        digest = handoff.sha256(self.plain)
        script = str(Path(handoff.__file__))
        env = {'PATH': os.environ['PATH'], handoff.PUBLIC_ENV: self.public}
        result = subprocess.run(['python3', script, 'seal', '--archive', str(self.plain), '--output', str(self.sealed)],
                                env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        env = {'PATH': os.environ['PATH'], handoff.PRIVATE_ENV: self.private}
        out = self.dir / 'opened.zip'
        result = subprocess.run(['python3', script, 'open', '--sealed', str(self.sealed), '--output', str(out), '--sha256', digest],
                                env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(handoff.sha256(out), digest)
        self.assertNotIn('PRIVATE KEY', result.stdout + result.stderr)
        result = subprocess.run(['python3', script, 'open', '--sealed', str(self.sealed), '--output', str(self.dir / 'o2.zip'), '--sha256', digest],
                                env={'PATH': os.environ['PATH']}, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(handoff.PRIVATE_ENV, result.stderr)


if __name__ == '__main__':
    unittest.main()
