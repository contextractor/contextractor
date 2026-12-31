"""Regression checks for Readability CLI staging and universal wheel validation."""

from __future__ import annotations

import importlib.util
import json
import shutil
from pathlib import Path

import pytest

PACKAGE = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("stage_vendor", PACKAGE / "scripts/stage_vendor.py")
assert SPEC and SPEC.loader
STAGING = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(STAGING)


def payload(root: Path) -> None:
    """Create a synthetic flattened runtime tree."""
    (root / "dist").mkdir(parents=True)
    (root / "dist/cli.js").write_text("export {};", encoding="utf-8")
    manifest = {"type": "module", "dependencies": dict.fromkeys(STAGING.REQUIRED_PACKAGES, "1.0.0")}
    (root / "package.json").write_text(json.dumps(manifest), encoding="utf-8")
    for name in STAGING.REQUIRED_PACKAGES:
        directory = root / "node_modules" / name
        directory.mkdir(parents=True)
        (directory / "package.json").write_text(
            json.dumps({"name": name, "version": "1.0.0"}), encoding="utf-8"
        )
    core = root / "node_modules/playwright-core"
    core.mkdir()
    (core / "package.json").write_text(
        '{"name":"playwright-core","version":"1.63.0"}', encoding="utf-8"
    )


def test_payload_requires_readability_and_conversion_dependencies(tmp_path: Path) -> None:
    payload(tmp_path)
    STAGING.validate_payload(tmp_path)
    (tmp_path / "node_modules/turndown/package.json").unlink()
    with pytest.raises(ValueError, match="turndown"):
        STAGING.validate_payload(tmp_path)


def test_payload_rejects_native_addons(tmp_path: Path) -> None:
    payload(tmp_path)
    (tmp_path / "obsolete.node").write_bytes(b"native")
    with pytest.raises(ValueError, match="native binary"):
        STAGING.validate_payload(tmp_path)


@pytest.mark.parametrize("version", ["0.9.0", "^1.0.0", None])
def test_payload_rejects_unlocked_or_mismatched_dependencies(
    tmp_path: Path, version: str | None
) -> None:
    payload(tmp_path)
    manifest = json.loads((tmp_path / "package.json").read_text(encoding="utf-8"))
    manifest["dependencies"]["jsdom"] = version
    (tmp_path / "package.json").write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError, match="version mismatch: jsdom"):
        STAGING.validate_payload(tmp_path)


def test_version_mismatch_preserves_existing_vendor_tree(
    staging_tree: tuple[Path, Path],
) -> None:
    deploy, _ = staging_tree
    STAGING.CLI_DEST.mkdir(parents=True)
    marker = STAGING.CLI_DEST / "retained"
    marker.write_text("previous good build", encoding="utf-8")
    dependency = deploy / "node_modules/jsdom/package.json"
    dependency.write_text('{"name":"jsdom","version":"0.9.0"}', encoding="utf-8")
    with pytest.raises(ValueError, match="version mismatch: jsdom"):
        STAGING.stage(deploy)
    assert marker.read_text(encoding="utf-8") == "previous good build"


def test_payload_accepts_locked_peer_suffix(tmp_path: Path) -> None:
    payload(tmp_path)
    manifest = json.loads((tmp_path / "package.json").read_text(encoding="utf-8"))
    manifest["dependencies"]["playwright"] = "1.0.0(peer@2.0.0)"
    (tmp_path / "package.json").write_text(json.dumps(manifest), encoding="utf-8")
    STAGING.validate_payload(tmp_path)


def test_staging_removes_dashboard_and_validation_rejects_its_return(
    staging_tree: tuple[Path, Path],
) -> None:
    deploy, _ = staging_tree
    dashboard = deploy / "node_modules/playwright-core/lib/vite/dashboard"
    (dashboard / "assets").mkdir(parents=True)
    (dashboard / "index.html").write_text("unused dashboard", encoding="utf-8")
    with pytest.raises(ValueError, match="unprepared Playwright dashboard"):
        STAGING.validate_payload(deploy)
    STAGING.stage(deploy)
    assert not dashboard.exists()
    restored = STAGING.CLI_DEST / "node_modules/playwright-core/lib/vite/dashboard"
    (restored / "assets").mkdir(parents=True)
    (restored / "index.html").write_text("unused dashboard", encoding="utf-8")
    with pytest.raises(ValueError, match="unprepared Playwright dashboard"):
        STAGING.validate_payload(STAGING.CLI_DEST)


def test_failed_staging_preserves_existing_vendor_tree(tmp_path: Path, monkeypatch) -> None:
    existing = tmp_path / "existing"
    existing.mkdir()
    marker = existing / "retained"
    marker.write_text("previous good build", encoding="utf-8")
    monkeypatch.setattr(STAGING, "CLI_DEST", existing)
    with pytest.raises(ValueError, match="dist/cli.js"):
        STAGING.stage(tmp_path / "missing")
    assert marker.read_text(encoding="utf-8") == "previous good build"


@pytest.fixture
def staging_tree(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path]:
    """Isolate authored legal files, deploy input, and staged package."""
    engine = tmp_path / "engine"
    package = engine / "packages/python"
    package.mkdir(parents=True)
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt"):
        (engine / name).write_text(f"Project {name}\n", encoding="utf-8")
    vendor = package / "src/contextractor/_vendor"
    monkeypatch.setattr(STAGING, "PACKAGE", package)
    monkeypatch.setattr(STAGING, "VENDOR", vendor)
    monkeypatch.setattr(STAGING, "CLI_DEST", vendor / "cli")
    deploy = tmp_path / "deploy"
    payload(deploy)
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt"):
        shutil.copy2(engine / name, deploy / "dist" / name)
    dependency = deploy / "node_modules/turndown"
    (dependency / "LICENSE").write_bytes(b"Dependency license\r\n")
    return deploy, package


def test_staging_collects_embedded_and_nested_notices(staging_tree: tuple[Path, Path]) -> None:
    deploy, package = staging_tree
    notices = {
        "node_modules/playwright/ThirdPartyNotices.txt": b"Playwright bundled notices\r\n",
        "node_modules/playwright/lib/bundle.js.LICENSE": b"Extracted bundle notice\n",
        "node_modules/tslib/CopyrightNotice.txt": b"Copyright Microsoft\n",
        "node_modules/@tokenizer/token/README.md": b"Permission is hereby granted, example terms\n",
        "node_modules/type-fest/readme.md": b"SPDX-License-Identifier: (MIT OR CC0-1.0)\n",
        "node_modules/nested/node_modules/other/COPYING": b"Nested terms\n",
    }
    for relative, content in notices.items():
        target = deploy / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    (deploy / "node_modules/turndown/license.js").write_text("export {};", encoding="utf-8")
    (deploy / "node_modules/turndown/README.md").write_text("Usage only", encoding="utf-8")
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt"):
        shutil.copy2(package.parent.parent / name, deploy / "dist" / name)
    STAGING.stage(deploy)
    legal = package / "src/contextractor/_vendor/licenses"
    collected = [path for path in legal.rglob("*") if path.is_file()]
    assert sorted(path.read_bytes() for path in collected) == sorted(
        [*notices.values(), b"Dependency license\r\n"]
    )
    for relative, content in notices.items():
        assert (STAGING.CLI_DEST / relative).read_bytes() == content
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.txt"):
        assert (package / name).read_bytes() == (package.parent.parent / name).read_bytes()


def test_staging_follows_linked_dependency_notices(staging_tree: tuple[Path, Path]) -> None:
    deploy, package = staging_tree
    linked = deploy.parent / "linked"
    linked.mkdir()
    (linked / "ThirdPartyNotices.txt").write_bytes(b"Linked notice\r\n")
    (deploy / "node_modules/linked").symlink_to(linked, target_is_directory=True)
    STAGING.stage(deploy)
    assert not (STAGING.CLI_DEST / "node_modules/linked").is_symlink()
    assert b"Linked notice\r\n" in [
        path.read_bytes()
        for path in (package / "src/contextractor/_vendor/licenses").rglob("*")
        if path.is_file()
    ]


def test_linked_native_rejected_before_replacing_staged_tree(
    staging_tree: tuple[Path, Path],
) -> None:
    deploy, _ = staging_tree
    STAGING.CLI_DEST.mkdir(parents=True)
    marker = STAGING.CLI_DEST / "retained"
    marker.write_text("previous good build", encoding="utf-8")
    linked = deploy.parent / "linked"
    linked.mkdir()
    (linked / "addon.node").write_bytes(b"native")
    (deploy / "node_modules/linked").symlink_to(linked, target_is_directory=True)
    with pytest.raises(ValueError, match="native binary"):
        STAGING.stage(deploy)
    assert marker.read_text(encoding="utf-8") == "previous good build"


def test_directory_link_cycle_is_rejected(staging_tree: tuple[Path, Path]) -> None:
    deploy, _ = staging_tree
    (deploy / "node_modules/cycle").symlink_to(deploy, target_is_directory=True)
    with pytest.raises(ValueError, match="link cycle"):
        STAGING.stage(deploy)


def test_staging_requires_authored_third_party_notices(staging_tree: tuple[Path, Path]) -> None:
    deploy, package = staging_tree
    (package.parent.parent / "THIRD-PARTY-NOTICES.txt").unlink()
    with pytest.raises(ValueError, match="THIRD-PARTY-NOTICES"):
        STAGING.stage(deploy)


def test_staging_rejects_empty_dependency_legal_collection(staging_tree: tuple[Path, Path]) -> None:
    deploy, _ = staging_tree
    (deploy / "node_modules/turndown/LICENSE").unlink()
    with pytest.raises(ValueError, match="no third-party legal files"):
        STAGING.stage(deploy)


@pytest.mark.parametrize(
    "damage", ["missing", "changed", "extra", "project", "project_empty", "dist", "authored"]
)
def test_wheel_hook_rejects_incomplete_legal_files(
    staging_tree: tuple[Path, Path], damage: str
) -> None:
    deploy, package = staging_tree
    STAGING.stage(deploy)
    # Seed the hook's input independently of the staging behavior tested above.
    shutil.copy2(package.parent.parent / "THIRD-PARTY-NOTICES.txt", package)
    (package / "scripts").mkdir()
    shutil.copy2(PACKAGE / "scripts/stage_vendor.py", package / "scripts/stage_vendor.py")
    shutil.copy2(PACKAGE / "scripts/prepare_runtime.mjs", package / "scripts/prepare_runtime.mjs")
    spec = importlib.util.spec_from_file_location("hatch_build", PACKAGE / "hatch_build.py")
    assert spec and spec.loader
    hook_module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hook_module)
    hook = hook_module.CustomBuildHook(str(package), {}, {}, None, str(package), "wheel")
    build_data = {}
    hook.initialize("standard", build_data)
    assert build_data["tag"] == "py3-none-any"
    collected = next((package / "src/contextractor/_vendor/licenses").glob("*/*"))
    if damage == "missing":
        collected.unlink()
    elif damage == "changed":
        collected.write_text("stale notice", encoding="utf-8")
    elif damage == "extra":
        (collected.parent / "COPYING").write_text("obsolete notice", encoding="utf-8")
    elif damage == "project":
        (package / "THIRD-PARTY-NOTICES.txt").unlink()
    elif damage == "project_empty":
        (package / "NOTICE").write_text("", encoding="utf-8")
    elif damage == "dist":
        (STAGING.CLI_DEST / "dist/NOTICE").write_text("stale notice", encoding="utf-8")
    else:
        (package.parent.parent / "NOTICE").write_text("updated notice", encoding="utf-8")
    with pytest.raises(ValueError, match="legal file|legal files|THIRD-PARTY-NOTICES"):
        hook.initialize("standard", {})


def test_sdist_remains_unsupported(tmp_path: Path) -> None:
    spec = importlib.util.spec_from_file_location("hatch_build", PACKAGE / "hatch_build.py")
    assert spec and spec.loader
    hook_module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(hook_module)
    hook = hook_module.CustomBuildHook(str(tmp_path), {}, {}, None, str(tmp_path), "sdist")
    with pytest.raises(ValueError, match="Source distributions are not supported"):
        hook.initialize("standard", {})
