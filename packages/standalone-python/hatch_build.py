"""Require a staged JavaScript CLI and legal files before building a universal wheel."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class CustomBuildHook(BuildHookInterface):
    """Build one py3-none-any wheel; Node is a separate runtime dependency."""

    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        if self.target_name == "sdist":
            raise ValueError("Source distributions are not supported; build the staged wheel")
        build_data["pure_python"] = True
        build_data["tag"] = "py3-none-any"
        if version == "editable":
            return
        root = Path(self.root)
        spec = importlib.util.spec_from_file_location(
            "stage_vendor", root / "scripts/stage_vendor.py"
        )
        if spec is None or spec.loader is None:
            raise RuntimeError("Cannot load payload validation")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.validate_payload(root / "src/contextractor/_vendor/cli")
        module.validate_legal_files(root)
