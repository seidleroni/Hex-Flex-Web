"""Machine-local test material that must never be committed.

Real firmware is proprietary, and the oracle tools live in machine-specific places, so
their locations are read from ``tests/real_corpus.local.json`` (gitignored — copy
``tests/real_corpus.example.json``) or from the file named by ``HEXFLEX_REAL_CORPUS``.
Everything is optional: a test that needs a missing entry skips, and a missing tool
falls back to the one on PATH.
"""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = Path(os.environ.get("HEXFLEX_REAL_CORPUS", ROOT / "tests" / "real_corpus.local.json"))
CONFIG: dict = json.loads(CONFIG_PATH.read_text(encoding="utf-8")) if CONFIG_PATH.exists() else {}

# Placeholder for an absent entry: a path that never exists, so callers can just .exists().
_MISSING = ROOT / "test_output" / "__not_configured__"


def real_file(role: str) -> Path:
    """A real firmware file by role (e.g. "build_a"); relative names resolve against "dir"."""
    name = CONFIG.get("files", {}).get(role)
    if not name:
        return _MISSING / role
    p = Path(name)
    return p if p.is_absolute() or "dir" not in CONFIG else Path(CONFIG["dir"]) / p


def big_file() -> Path:
    """A very large image (the STM32Cube "FULL" demo, ~117 MB) for the slow tests."""
    return Path(CONFIG["big"]) if CONFIG.get("big") else _MISSING / "big"


def corpus_globs() -> list[str]:
    """Extra folders / globs of real files for cross-validation."""
    return list(CONFIG.get("cross_validate_sources", []))


def tool(name: str, *on_path: str) -> str:
    """A tool from the config, else the first of `on_path` found on PATH, else `name`."""
    configured = CONFIG.get("tools", {}).get(name)
    if configured and os.path.exists(configured):
        return configured
    for n in on_path:
        found = shutil.which(n)
        if found:
            return found
    return configured or name
