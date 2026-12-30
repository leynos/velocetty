"""Bind installer trial workspaces and diagnostics at the host boundary."""

import tempfile
from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from pathlib import Path
from typing import NamedTuple

from reporting import report

LogDirectory = Callable[[Mapping[str, str]], Path]
Reporter = Callable[[str, Path | None], None]


def create_msi_logs(environment: Mapping[str, str]) -> Path:
    """Allocate persistent failure diagnostics for a single MSI trial.

    Parameters
    ----------
    environment : Mapping[str, str]
        Hosted job environment including the checked-out workspace.

    Returns
    -------
    Path
        A unique directory under the workflow's diagnostic upload path.
    """
    logs = Path(environment["GITHUB_WORKSPACE"]) / "target/msi-logs"
    logs.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix="trial-", dir=logs))


class TrialIO(NamedTuple):
    """Bind temporary storage and stage reporting for a disposable host.

    Attributes
    ----------
    workspace : Callable
        Open a temporary directory, optionally beside a file being moved.
    report : Reporter
        Write a trial stage without modifying the qualification receipt.
    """

    workspace: Callable[[Path | None], AbstractContextManager[str]] = lambda parent: (
        tempfile.TemporaryDirectory(dir=parent)
    )
    report: Reporter = report
