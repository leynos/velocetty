"""Compose package qualification inputs at the command-line boundary.

Example::

    python3 scripts/weekly/qualification_cli.py weekly-2026-12-28 <commit> artifacts qualification-evidence

This module loads package manifests and target receipts, then passes the parsed
facts to the pure qualification validator.
"""

import sys
from pathlib import Path

from qualification import validate_qualification
from qualification_io import load_qualification_inputs


def main(arguments: list[str]) -> None:
    """Validate downloaded package and evidence directories from the CLI.

    Example: `main([tag, sha, "artifacts", "evidence"])` prints the count.

    Parameters
    ----------
    arguments : list[str]
        Tag, commit, downloaded package root and evidence directory.

    Raises
    ------
    ValueError
        A receipt or its target binding fails validation.
    SystemExit
        The argument count is incorrect.
    """
    if len(arguments) != 4:
        raise SystemExit(
            "usage: qualification_cli.py <tag> <commit> <package-artifact-root> <evidence-dir>"
        )
    tag, commit, package_root, evidence_root = arguments
    package_hashes, parsed_records = load_qualification_inputs(
        tag, commit, Path(package_root), Path(evidence_root)
    )
    records = validate_qualification(tag, commit, package_hashes, parsed_records)
    print(f"Validated {len(records)} package qualification targets for {tag}")


if __name__ == "__main__":
    main(sys.argv[1:])
