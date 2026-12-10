from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/"
PYODIDE_PACKAGES = (
    "numpy",
    "pillow",
    "shapely",
    "pyyaml",
    "pydantic",
)
DEFAULT_BOXES_SOURCE = "git+https://github.com/florianfesti/boxes.git"
PURE_PYTHON_DEPS = (
    "affine>=3.0.1",
    "attrs",
    "markdown",
    "qrcode>=7.3.1",
    "rectpack",
    "svgpathtools",
    "svgwrite",
)


def run_pip(*args: str, capture: bool = False) -> subprocess.CompletedProcess[str]:
    cmd = [sys.executable, "-m", "pip", *args]
    return subprocess.run(cmd, check=not capture, capture_output=capture, text=True)


def build_wheel(spec: str, wheels_dir: Path) -> None:
    run_pip("wheel", "--no-deps", "--wheel-dir", str(wheels_dir), spec)


def fetch_pure_wheel(spec: str, wheels_dir: Path) -> None:
    result = run_pip(
        "download",
        "--only-binary=:all:",
        "--no-deps",
        "--dest",
        str(wheels_dir),
        spec,
        capture=True,
    )
    if result.returncode != 0:
        build_wheel(spec, wheels_dir)


def collect_and_verify_wheels(wheels_dir: Path, expected_count: int) -> list[str]:
    entries = sorted(p for p in wheels_dir.iterdir() if p.is_file())
    invalid = [p.name for p in entries if not p.name.endswith("none-any.whl")]
    if invalid:
        raise RuntimeError(
            f"Non-pure-Python or unexpected artifacts in {wheels_dir}: {', '.join(invalid)}"
        )
    if len(entries) != expected_count:
        raise RuntimeError(
            f"Expected {expected_count} pure-Python wheels, found {len(entries)}: "
            f"{', '.join(p.name for p in entries)}"
        )
    return [p.name for p in entries]


def build_manifest(wheels: list[str]) -> dict[str, object]:
    return {
        "pyodideIndexUrl": PYODIDE_INDEX_URL,
        "pyodidePackages": list(PYODIDE_PACKAGES),
        "wheels": wheels,
    }


def resolve_boxes_spec(boxes_source: str) -> str:
    if "://" in boxes_source:
        return f"boxes @ {boxes_source}"
    return boxes_source


def build_site(out_dir: Path, boxes_source: str) -> tuple[list[str], int]:
    out_dir = out_dir.resolve()
    if out_dir == REPO_ROOT or out_dir == out_dir.parent:
        raise ValueError(f"Refusing to overwrite unsafe output directory: {out_dir}")

    web_dir = REPO_ROOT / "web"
    if not web_dir.is_dir():
        raise FileNotFoundError(f"Web directory not found: {web_dir}")

    out_dir.parent.mkdir(parents=True, exist_ok=True)
    stage_dir = out_dir.with_name(f".{out_dir.name}.staging")
    if stage_dir.exists():
        shutil.rmtree(stage_dir)

    try:
        shutil.copytree(web_dir, stage_dir)
        (stage_dir / ".nojekyll").write_text("", encoding="utf-8")

        wheels_dir = stage_dir / "wheels"
        wheels_dir.mkdir(parents=True, exist_ok=True)

        repo_build_dir = REPO_ROOT / "build"
        had_repo_build_dir = repo_build_dir.exists()
        try:
            build_wheel(str(REPO_ROOT), wheels_dir)
        finally:
            if not had_repo_build_dir and repo_build_dir.exists():
                shutil.rmtree(repo_build_dir)

        build_wheel(resolve_boxes_spec(boxes_source), wheels_dir)
        for dep in PURE_PYTHON_DEPS:
            fetch_pure_wheel(dep, wheels_dir)

        wheels = collect_and_verify_wheels(wheels_dir, expected_count=len(PURE_PYTHON_DEPS) + 2)
        total_bytes = sum((wheels_dir / name).stat().st_size for name in wheels)

        manifest = build_manifest(wheels)
        (wheels_dir / "manifest.json").write_text(
            json.dumps(manifest, indent=2) + "\n",
            encoding="utf-8",
        )

        if out_dir.exists():
            shutil.rmtree(out_dir)
        stage_dir.rename(out_dir)
    except Exception:
        if stage_dir.exists():
            shutil.rmtree(stage_dir)
        raise

    return wheels, total_bytes


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build static GitHub Pages bundle with pure-Python wheels for Pyodide."
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=REPO_ROOT / "dist",
        help="Output directory (default: <repo_root>/dist).",
    )
    parser.add_argument(
        "--boxes-source",
        default=DEFAULT_BOXES_SOURCE,
        help="Source URL or local path for boxes.py.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    out_dir = args.out.resolve()
    wheels, total_bytes = build_site(out_dir, args.boxes_source)
    total_mb = total_bytes / (1024 * 1024)
    print(f"Built {len(wheels)} pure-Python wheels ({total_mb:.2f} MB) into {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
