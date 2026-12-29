"""Wire verified weekly inputs and GitHub adapters at the workflow boundary."""

import argparse
import os
from pathlib import Path

from artifacts import upload_set
from policy import week
from publish import PublicationContext, publish
from release_api import Github
from release_ports import Build
from reporting import report
from retention import run_cleanup


def _summary() -> Path | None:
    output = os.environ.get("GITHUB_STEP_SUMMARY")
    return Path(output) if output else None


def publish_week(arguments: list[str]) -> None:
    """Publish the validated matrix for one weekly workflow run.

    Parameters
    ----------
    arguments : list[str]
        One weekly tag argument.
    Returns
    -------
    None
    Raises
    ------
    RuntimeError, ValueError, KeyError, OSError, subprocess.SubprocessError
        The tag or environment is invalid, or artifact/GitHub I/O fails.

    Notes
    -----
    Reads packages and receipts, uploads a draft release, then publishes it.
    Example: ``publish_week(["week-2026-12-28"])``.
    """
    (selected,) = arguments
    week(selected)
    build = Build(
        *(
            os.environ["GITHUB_" + key]
            for key in ("REPOSITORY", "SERVER_URL", "RUN_ID", "SHA")
        )
    )
    summary = _summary()
    upload = upload_set(Path("artifacts"), selected, build.sha)
    publish(
        Github(root=Path("artifacts")),
        upload,
        selected,
        PublicationContext(build, lambda message: report(message, summary)),
    )


def prune_week(arguments: list[str]) -> None:
    """Apply retention to the selected verified weekly release.

    Parameters
    ----------
    arguments : list[str]
        One weekly tag argument.
    Returns
    -------
    None
    Raises
    ------
    RuntimeError, ValueError, OSError, subprocess.SubprocessError
        The tag is invalid or the retention/GitHub operation fails.

    Notes
    -----
    May delete a release and matching tag after ownership checks.
    Example: ``prune_week(["week-2026-12-28"])``.
    """
    (selected,) = arguments
    summary = _summary()
    run_cleanup(Github(), selected, lambda message: report(message, summary))


def main() -> None:
    """Select a single weekly command, for example release_cli.py publish TAG."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("publish", "prune"))
    parser.add_argument("tag")
    args = parser.parse_args()
    command = publish_week if args.action == "publish" else prune_week
    command([args.tag])


if __name__ == "__main__":
    main()
