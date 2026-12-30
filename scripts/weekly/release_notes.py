"""Render weekly release notes without contacting GitHub."""

from policy import week
from release_ports import MARKER, Build


def release_notes(tag: str, build: Build) -> str:
    """Describe the weekly build and link its verification material.

    Parameters
    ----------
    tag : str
        Weekly release tag.
    build : Build
        Repository, workflow run and commit identity.
    Returns
    -------
    str
        Markdown release notes with links to the build and install guide.
    Raises
    ------
    ValueError
        The tag does not identify a valid week.

    Example: ``release_notes(tag, build)`` creates the draft notes.
    """
    repo = f"{build.server}/{build.repository}"
    return (
        f"{MARKER}\nExperimental unsigned weekly for {week(tag)}. "
        f"[Commit]({repo}/commit/{build.sha}) · [Build and PTY checks]({repo}/actions/runs/{build.run})\n\n"
        "Select your OS and CPU. Extract the portable archive or use the native installer. "
        "Check the selected SHA256SUMS line against sha256sum or Get-FileHash before installation. "
        f"[Installation instructions]({repo}/blob/{build.sha}/docs/weekly-packages.md). "
        "Automatic updates default to the stable channel. Download subsequent weeklies manually."
    )
