"""Compose native staging dependencies at the weekly CLI boundary."""

import os
import platform
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

import native


def main(arguments: Sequence[str] | None = None) -> None:
    """Build the native context and run the requested weekly package stage.

    Parameters
    ----------
    arguments : Sequence[str] | None, default=None
        Optional CLI arguments. When omitted, the process command line is used.

    Returns
    -------
    None
        The command writes a native receipt as its output.

    Raises
    ------
    SystemExit
        If the command line does not contain a tag, platform and architecture.
    KeyError
        If ``GITHUB_SHA`` is missing from the environment.
    ValueError
        If the runner identity or package target is invalid.

    Examples
    --------
    ``main([tag, "linux", "x86_64"])`` stages and qualifies that Linux target.

    """
    arguments = sys.argv[1:] if arguments is None else arguments
    if len(arguments) != 3:
        raise SystemExit("usage: native.py <tag> <platform> <arch>")
    tag, system, arch = arguments
    root = Path.cwd()
    context = native.NativeContext(
        system,
        arch,
        native.Runner(os.environ["GITHUB_SHA"], platform.machine()),
        native.NativePaths(
            root / "cache",
            root / "dist",
            root / "target/weekly",
            root / "node_modules/electron/dist",
        ),
        subprocess.run,
    )
    pkg_reader = None
    if system == "macos":
        from macos_installer import pkg_architectures

        pkg_reader = pkg_architectures
    native.stage(tag, context, pkg_reader)


if __name__ == "__main__":
    main()
