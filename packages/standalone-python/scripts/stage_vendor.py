"""Stage the built CLI and JavaScript dependencies for a platform-independent wheel."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
from collections.abc import Iterator
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACKAGE = HERE.parent
VENDOR = PACKAGE / "src" / "contextractor" / "_vendor"
CLI_DEST = VENDOR / "cli"
REQUIRED_PACKAGES = ("@mozilla/readability", "dompurify", "jsdom", "turndown", "playwright")
PROJECT_LEGAL_NAMES = ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt")
LEGAL_TOKENS = ("LICENSE", "LICENCE", "NOTICE", "COPYING", "COPYRIGHT")
CODE_SUFFIXES = (".ts", ".js", ".mjs", ".cjs", ".map", ".json", ".py", ".sh")


def payload_files(root: Path) -> Iterator[Path]:
    """Visit files behind directory links, as the staging copy does."""
    seen: set[Path] = set()
    for directory, directories, files in os.walk(root, followlinks=True):
        path = Path(directory)
        resolved = path.resolve()
        if resolved in seen:
            directories[:] = []
            continue
        seen.add(resolved)
        for name in directories:
            child = path / name
            if child.is_symlink() and child.resolve() in {
                ancestor.resolve() for ancestor in (path, *path.parents)
            }:
                raise ValueError(f"Deploy tree contains a directory link cycle: {child}")
        for name in files:
            yield path / name


def legal_files(root: Path) -> Iterator[Path]:
    """Select dependency legal text, including notices embedded in READMEs."""
    for path in payload_files(root):
        if not path.is_file() or path.suffix.lower() in CODE_SUFFIXES:
            continue
        relative = path.relative_to(root)
        if relative.parent in (Path("."), Path("dist")) and path.name in PROJECT_LEGAL_NAMES:
            continue
        name = path.name.upper()
        if any(token in name for token in LEGAL_TOKENS):
            yield path
        elif name.startswith("README"):
            content = path.read_text(encoding="utf-8", errors="replace").lower()
            if any(
                marker in content
                for marker in (
                    "permission is hereby granted",
                    "redistribution and use in source and binary forms",
                    "this is free and unencumbered software",
                    "spdx-license-identifier:",
                )
            ):
                yield path


def collected_path(source: Path, cli: Path, legal: Path) -> Path:
    """Keep collected files at one depth for the license-files glob."""
    relative = source.relative_to(cli)
    owner = hashlib.sha256(str(relative.parent).encode()).hexdigest()[:16]
    return legal / owner / source.name


def validate_project_legal_files(project: Path, cli: Path) -> None:
    """Require nonempty project originals and identical copies in the CLI."""
    for name in PROJECT_LEGAL_NAMES:
        source = project / name
        if not source.is_file() or not source.read_bytes().strip():
            raise ValueError(f"Missing or empty project legal file: {name}")
        bundled = cli / "dist" / name
        if not bundled.is_file() or bundled.read_bytes() != source.read_bytes():
            raise ValueError(f"Missing or stale CLI project legal file: {name}")


def validate_legal_files(package: Path) -> None:
    """Require project notices and a byte-complete collection of vendored notices."""
    vendor = package / "src/contextractor/_vendor"
    cli = vendor / "cli"
    validate_project_legal_files(package, cli)
    for name in PROJECT_LEGAL_NAMES:
        original = package.parent.parent / name
        if original.is_file() and original.read_bytes() != (package / name).read_bytes():
            raise ValueError(f"Stale project legal file: {name}; stage the payload again")
    legal = vendor / "licenses"
    sources = list(legal_files(cli))
    if not sources:
        raise ValueError("Deploy tree contains no third-party legal files")
    expected: set[Path] = set()
    for source in sources:
        target = collected_path(source, cli, legal)
        expected.add(target)
        if not target.is_file() or target.read_bytes() != source.read_bytes():
            raise ValueError(f"Missing or stale collected legal file: {source.relative_to(cli)}")
    if {path for path in legal.rglob("*") if path.is_file()} != expected:
        raise ValueError("Collected legal files contain stale entries; stage the payload again")


def validate_payload(root: Path, *, prepared: bool = True) -> None:
    """Reject incomplete payloads and platform-dependent binaries before replacement."""
    if not (root / "dist" / "cli.js").is_file():
        raise ValueError("Deploy tree is missing dist/cli.js")
    for name in REQUIRED_PACKAGES:
        if not (root / "node_modules" / name / "package.json").is_file():
            raise ValueError(f"Deploy tree is missing runtime package {name}")
    manifest = json.loads((root / "package.json").read_text(encoding="utf-8"))
    dependencies = manifest.get("dependencies", {})
    if not all(name in dependencies for name in REQUIRED_PACKAGES):
        raise ValueError("Deploy manifest is missing required runtime dependencies")
    for name, expected in dependencies.items():
        dependency = root / "node_modules" / name / "package.json"
        if not dependency.is_file():
            raise ValueError(f"Deploy tree is missing runtime package {name}")
        actual = json.loads(dependency.read_text(encoding="utf-8")).get("version")
        # pnpm's dedicated manifest appends resolved peer versions in parentheses.
        version = expected.partition("(")[0] if isinstance(expected, str) else None
        if not isinstance(actual, str) or actual != version:
            raise ValueError(f"Deploy dependency version mismatch: {name}; use locked deployment")
    for filename in payload_files(root):
        if filename.is_file() and filename.suffix.lower() in {
            ".node",
            ".so",
            ".dylib",
            ".dll",
            ".exe",
        }:
            raise ValueError(
                f"Universal wheel cannot carry native binary: {filename.relative_to(root)}"
            )
    validate_runtime_assets(root, "check" if prepared else "inspect")


def validate_runtime_assets(root: Path, mode: str) -> None:
    """Use the same reviewed asset policy as Actor packaging."""
    result = subprocess.run(
        ["node", str(HERE / "prepare_runtime.mjs"), mode, str(root)],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        raise ValueError(f"Runtime asset policy failed ({mode}): {result.stderr.strip()}")


def stage(deploy_dir: Path) -> None:
    """Copy the validated deployment tree and collect third-party legal files."""
    validate_payload(deploy_dir, prepared=False)
    engine = PACKAGE.parent.parent
    validate_project_legal_files(engine, deploy_dir)
    if not any(legal_files(deploy_dir)):
        raise ValueError("Deploy tree contains no third-party legal files")
    validate_runtime_assets(deploy_dir, "prepare")
    if CLI_DEST.exists():
        shutil.rmtree(CLI_DEST)
    shutil.copytree(deploy_dir, CLI_DEST, symlinks=False)
    validate_payload(CLI_DEST)
    manifest = CLI_DEST / "package.json"
    data = json.loads(manifest.read_text(encoding="utf-8"))
    data["type"] = "module"
    manifest.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    legal = VENDOR / "licenses"
    if legal.exists():
        shutil.rmtree(legal)
    for filename in legal_files(CLI_DEST):
        target = collected_path(filename, CLI_DEST, legal)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(filename, target)
    for name in PROJECT_LEGAL_NAMES:
        shutil.copy2(engine / name, PACKAGE / name)
    init = VENDOR / "__init__.py"
    if not init.exists():
        init.write_text("", encoding="utf-8")
    validate_legal_files(PACKAGE)


def main() -> None:
    """Run the explicit local staging operation."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deploy-dir", required=True, type=Path)
    args = parser.parse_args()
    stage(args.deploy_dir.resolve())


if __name__ == "__main__":
    main()
