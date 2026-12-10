#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Sealed build-to-sign handoff of the unsigned owner test app (D665, SOL-1393-12).

Not used by any workflow since ruling 1393b: sealing inside the build job shares a runner with dependency code that could
subvert it (SOL-1393-13), so owner test runs of macos-release.yml stop before any upload. Kept, with its tests, for the
follow-up that seals in a separate job that never runs dependency code.

The build job of macos-release.yml runs npm ci and the app build, so it holds no secret. Actions artifacts of this public
repository can be downloaded by any signed-in reader, so the unsigned owner test app (cockpit open) never goes into one in
the clear: the build job seals it to the public key in the repository variable MACOS_OWNER_TEST_HANDOFF_PUBLIC_KEY, and
only the sign job, inside the owner-approved macos-release environment, holds the private key
(MACOS_OWNER_TEST_HANDOFF_PRIVATE_KEY) and opens it. A leaked private key exposes owner test apps only; it signs nothing.

Format: MAGIC | u16 length | RSA-OAEP(AES key + HMAC key) | IV | AES-256-CBC ciphertext | HMAC-SHA256 tag over all
before it. A fresh AES and HMAC key per seal; the tag is checked before anything is decrypted (encrypt-then-MAC), and the
opened archive must also match the SHA-256 the build job reported. Only the system openssl and the standard library are
used (no package install in the job that holds the key). The RSA keys are read from the environment and handed to openssl
through an inherited pipe, never a file or an argument; nothing here prints a key. The per-seal AES key is on openssl enc's
command line (enc takes a raw key only as -K hex): it is random per seal and exists only on that single-use runner, which
holds the plaintext anyway.

  seal   --archive A --output S                 (MACOS_OWNER_TEST_HANDOFF_PUBLIC_KEY)
  open   --sealed S --output A --sha256 HEX     (MACOS_OWNER_TEST_HANDOFF_PRIVATE_KEY)
  keygen --private-out PEM                      (owner, once: prints the public key; see README.md)
"""
import argparse
import hashlib
import hmac
import os
import re
import secrets
import struct
import subprocess
import sys
from pathlib import Path

MAGIC = b'MPHANDOFF1\n'
PUBLIC_ENV = 'MACOS_OWNER_TEST_HANDOFF_PUBLIC_KEY'
PRIVATE_ENV = 'MACOS_OWNER_TEST_HANDOFF_PRIVATE_KEY'
TAG = 32
CHUNK = 1 << 20


class HandoffError(Exception):
    pass


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as source:
        for block in iter(lambda: source.read(CHUNK), b''):
            digest.update(block)
    return digest.hexdigest()


def _pem(text, kind):
    text = (text or '').strip()
    if not re.fullmatch(rf'-----BEGIN {kind}-----\n[A-Za-z0-9+/=\n]+\n-----END {kind}-----', text.replace('\r', '')):
        raise HandoffError(f'expected a PEM {kind.lower()}')
    return text + '\n'


def _openssl(args, key, data=None, stdin=None, stdout=subprocess.PIPE):
    """Run openssl with the key on an inherited pipe (/dev/fd/N); errors never echo openssl's output."""
    read, write = os.pipe()
    try:
        os.write(write, key.encode())
    finally:
        os.close(write)
    try:
        args = [a.replace('{key}', f'/dev/fd/{read}') for a in args]
        result = subprocess.run(['openssl', *args], input=data, stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL,
                                pass_fds=(read,))
    finally:
        os.close(read)
    if result.returncode:
        raise HandoffError(f'openssl {args[0]} failed')
    return result.stdout


def _fresh(path):
    path = Path(path)
    if path.exists() or path.is_symlink():
        raise HandoffError(f'{path.name} already exists; refusing to overwrite')
    return path


def seal(archive, output, public_key):
    output = _fresh(output)
    public_key = _pem(public_key, 'PUBLIC KEY')
    enc_key, mac_key, iv = secrets.token_bytes(32), secrets.token_bytes(32), secrets.token_bytes(16)
    wrapped = _openssl(['pkeyutl', '-encrypt', '-pubin', '-inkey', '{key}', '-pkeyopt', 'rsa_padding_mode:oaep'],
                       public_key, data=enc_key + mac_key)
    if not wrapped or len(wrapped) > 0xFFFF:
        raise HandoffError('unexpected wrapped key length')
    header = MAGIC + struct.pack('>H', len(wrapped)) + wrapped + iv
    partial = output.with_name(output.name + '.partial')
    try:
        with open(_fresh(partial), 'xb') as sink:
            sink.write(header)
            sink.flush()
            _encrypt(archive, sink, enc_key, iv)
        tag = _tag(partial, mac_key, len(header), partial.stat().st_size)
        with open(partial, 'ab') as sink:
            sink.write(tag)
        os.replace(partial, output)
    finally:
        if partial.exists():
            partial.unlink()


def _encrypt(archive, sink, key, iv):
    result = subprocess.run(['openssl', 'enc', '-aes-256-cbc', '-e', '-K', key.hex(), '-iv', iv.hex(), '-in', str(archive)],
                            stdout=sink, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise HandoffError('openssl enc failed')


def _tag(path, mac_key, start, end):
    mac = hmac.new(mac_key, digestmod=hashlib.sha256)
    with open(path, 'rb') as source:
        remaining = end
        while remaining:
            block = source.read(min(CHUNK, remaining))
            if not block:
                raise HandoffError('sealed file is truncated')
            mac.update(block)
            remaining -= len(block)
    return mac.digest()


def open_sealed(sealed, output, private_key, expected_sha256):
    output = _fresh(output)
    private_key = _pem(private_key, 'PRIVATE KEY')
    if not re.fullmatch(r'[0-9a-f]{64}', expected_sha256 or ''):
        raise HandoffError('expected the build job\'s archive SHA-256')
    sealed = Path(sealed)
    size = sealed.stat().st_size
    with open(sealed, 'rb') as source:
        if source.read(len(MAGIC)) != MAGIC:
            raise HandoffError('not a sealed handoff')
        (length,) = struct.unpack('>H', source.read(2))
        wrapped = source.read(length)
        iv = source.read(16)
        start = source.tell()
        if len(wrapped) != length or len(iv) != 16 or size - start < TAG + 16:
            raise HandoffError('sealed file is truncated')
        source.seek(size - TAG)
        tag = source.read(TAG)
    keys = _openssl(['pkeyutl', '-decrypt', '-inkey', '{key}', '-pkeyopt', 'rsa_padding_mode:oaep'], private_key, data=wrapped)
    if len(keys) != 64:
        raise HandoffError('unexpected key length')
    enc_key, mac_key = keys[:32], keys[32:]
    if not hmac.compare_digest(_tag(sealed, mac_key, 0, size - TAG), tag):
        raise HandoffError('sealed file was changed after the build job sealed it')
    partial = output.with_name(output.name + '.partial')
    try:
        with open(_fresh(partial), 'xb') as sink:
            process = subprocess.Popen(['openssl', 'enc', '-aes-256-cbc', '-d', '-K', enc_key.hex(), '-iv', iv.hex()],
                                       stdin=subprocess.PIPE, stdout=sink, stderr=subprocess.DEVNULL)
            try:
                with open(sealed, 'rb') as source:
                    source.seek(start)
                    remaining = size - TAG - start
                    while remaining:
                        block = source.read(min(CHUNK, remaining))
                        process.stdin.write(block)
                        remaining -= len(block)
            finally:
                process.stdin.close()
            if process.wait():
                raise HandoffError('openssl enc failed')
        if sha256(partial) != expected_sha256:
            raise HandoffError('opened archive is not the one the build job reported')
        os.replace(partial, output)
    finally:
        if partial.exists():
            partial.unlink()


def keygen(private_out):
    """Owner, once: an RSA-3072 key pair. Returns the public key PEM; the private key file is created 0600."""
    private_out = _fresh(private_out)
    old = os.umask(0o077)
    try:
        result = subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072',
                                 '-out', str(private_out)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        os.umask(old)
    if result.returncode:
        raise HandoffError('openssl genpkey failed')
    public = subprocess.run(['openssl', 'pkey', '-in', str(private_out), '-pubout'], capture_output=True, text=True)
    if public.returncode:
        raise HandoffError('openssl pkey failed')
    return _pem(public.stdout, 'PUBLIC KEY')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command', required=True)
    s = sub.add_parser('seal'); s.add_argument('--archive', required=True); s.add_argument('--output', required=True)
    o = sub.add_parser('open'); o.add_argument('--sealed', required=True); o.add_argument('--output', required=True)
    o.add_argument('--sha256', required=True)
    k = sub.add_parser('keygen'); k.add_argument('--private-out', required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == 'seal':
            if not os.environ.get(PUBLIC_ENV, '').strip():
                raise HandoffError(f'{PUBLIC_ENV} is not set (repository variable; see README.md)')
            seal(args.archive, args.output, os.environ[PUBLIC_ENV])
            print(f'sealed {Path(args.output).name}')
        elif args.command == 'open':
            if not os.environ.get(PRIVATE_ENV, '').strip():
                raise HandoffError(f'{PRIVATE_ENV} is not set in the macos-release environment (see README.md)')
            open_sealed(args.sealed, args.output, os.environ[PRIVATE_ENV], args.sha256)
            print(f'opened {Path(args.output).name} (tag and SHA-256 match the build job)')
        else:
            sys.stdout.write(keygen(args.private_out))
    except (HandoffError, OSError) as error:
        print(f'handoff: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
