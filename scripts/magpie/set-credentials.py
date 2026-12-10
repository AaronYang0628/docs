#!/usr/bin/env python3
"""Prompt for the Magpie login password and update its Kubernetes Secrets."""

from __future__ import annotations

import argparse
import getpass
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import bcrypt


NAMESPACE = "magpie"


def read_key(path: Path) -> bytes:
    value = path.read_text(encoding="utf-8").strip()
    if "://" in value:
        value = parse_qs(urlsplit(value).query).get("k", [""])[0]
    if re.fullmatch(r"[A-Za-z0-9._~-]{16,}", value) is None:
        raise SystemExit("The Magpie key file must contain a valid key or a Magpie URL with ?k=.")
    return value.encode("ascii")


def apply_secret(name: str, files: dict[str, Path]) -> None:
    command = [
        "kubectl",
        "-n",
        NAMESPACE,
        "create",
        "secret",
        "generic",
        name,
    ]
    command.extend(f"--from-file={key}={path}" for key, path in files.items())
    command.extend(["--dry-run=client", "-o", "yaml"])
    manifest = subprocess.run(command, check=True, capture_output=True).stdout
    subprocess.run(
        ["kubectl", "-n", NAMESPACE, "apply", "--server-side", "-f", "-"],
        input=manifest,
        check=True,
        stdout=subprocess.DEVNULL,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--key-file",
        type=Path,
        default=Path("magpie.key"),
        help="private file containing the Magpie URL or key (default: ./magpie.key)",
    )
    args = parser.parse_args()

    password = getpass.getpass("Choose the Magpie website password: ")
    confirmation = getpass.getpass("Repeat the password: ")
    password_bytes = password.encode("utf-8")
    if password != confirmation:
        raise SystemExit("Passwords did not match.")
    if len(password_bytes) < 16:
        raise SystemExit("Choose a password with at least 16 UTF-8 bytes.")
    if len(password_bytes) > 72:
        raise SystemExit("Choose a password with no more than 72 UTF-8 bytes.")

    web_key = read_key(args.key_file)
    password_hash = bcrypt.hashpw(password_bytes, bcrypt.gensalt(rounds=12))

    with tempfile.TemporaryDirectory(prefix="magpie-credentials-", dir="/tmp/opencode") as directory:
        private_dir = Path(directory)
        os.chmod(private_dir, 0o700)
        key_path = private_dir / "key"
        auth_path = private_dir / "auth"
        key_path.write_bytes(web_key)
        auth_path.write_bytes(b"magpie:" + password_hash + b"\n")
        os.chmod(key_path, 0o600)
        os.chmod(auth_path, 0o600)

        apply_secret("magpie-upstream", {"key": key_path})
        apply_secret("magpie-auth", {"auth": auth_path})

    subprocess.run(
        ["kubectl", "-n", NAMESPACE, "rollout", "restart", "deployment/magpie-proxy"],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    subprocess.run(
        [
            "kubectl",
            "-n",
            NAMESPACE,
            "rollout",
            "status",
            "deployment/magpie-proxy",
            "--timeout=180s",
        ],
        check=True,
    )
    print("Magpie credentials updated in the magpie namespace.")


if __name__ == "__main__":
    main()
