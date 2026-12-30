"""Compare installed applications with their staged or portable package trees."""

import os
import stat
from pathlib import Path

from artifacts import digest
from policy import require


def _tree_nodes(root: Path) -> dict[Path, Path]:
    require(not root.is_symlink() and root.is_dir(), f"Invalid package tree: {root}")
    return {path.relative_to(root): path for path in root.rglob("*")}


def _compare_regular_file(
    relative: Path,
    left: Path,
    right: Path,
    allow_installed_sandbox_mode: bool,
) -> None:
    left_mode = stat.S_IMODE(left.lstat().st_mode)
    right_mode = stat.S_IMODE(right.lstat().st_mode)
    sandbox_modes = (
        allow_installed_sandbox_mode
        and relative == Path("chrome-sandbox")
        and left_mode in {0o755, 0o4755}
        and right_mode == 0o4755
    )
    require(
        left_mode == right_mode or sandbox_modes,
        f"Package file mode differs: {relative}",
    )
    require(digest(left) == digest(right), f"Package file bytes differ: {relative}")


def _compare_entry(
    relative: Path,
    left: Path,
    right: Path,
    allow_installed_sandbox_mode: bool,
) -> None:
    left_info, right_info = left.lstat(), right.lstat()
    require(
        stat.S_IFMT(left_info.st_mode) == stat.S_IFMT(right_info.st_mode),
        f"Package entry type differs: {relative}",
    )
    if stat.S_ISLNK(left_info.st_mode):
        require(
            os.readlink(left) == os.readlink(right),
            f"Package symlink differs: {relative}",
        )
        return
    if stat.S_ISREG(left_info.st_mode):
        _compare_regular_file(relative, left, right, allow_installed_sandbox_mode)
        return
    if stat.S_ISDIR(left_info.st_mode):
        require(
            stat.S_IMODE(left_info.st_mode) == stat.S_IMODE(right_info.st_mode),
            f"Package directory mode differs: {relative}",
        )
        return
    raise ValueError(f"Unsupported package entry type: {relative}")


def compare_trees(
    left: Path, right: Path, *, allow_installed_sandbox_mode: bool = False
) -> None:
    """Require equal package trees, with one optional sandbox mode exception.

    Parameters
    ----------
    left : Path
        Staged, extracted or packaged application tree.
    right : Path
        Installed or exported application tree to compare against *left*.
    allow_installed_sandbox_mode : bool, optional
        Allow ``chrome-sandbox`` to change from ``0755`` to ``04755`` in
        *right*. All bytes, link targets, other modes and entry types must
        still match.

    Returns
    -------
    None
        Returns only after both trees have matching entries and metadata.

    Raises
    ------
    ValueError
        If a tree is invalid, an entry differs, or an unsupported file type is
        present.
    OSError
        If either tree or one of its entries cannot be inspected or read.

    Examples
    --------
    >>> compare_trees(Path("dist/linux-unpacked"), Path("/opt/Hyper"))
    """
    left_nodes, right_nodes = _tree_nodes(left), _tree_nodes(right)
    require(
        stat.S_IMODE(left.stat().st_mode) == stat.S_IMODE(right.stat().st_mode),
        "Package root directory modes differ",
    )
    if left_nodes.keys() != right_nodes.keys():
        missing = sorted(str(path) for path in left_nodes.keys() - right_nodes.keys())
        extra = sorted(str(path) for path in right_nodes.keys() - left_nodes.keys())
        raise ValueError(
            f"Package tree entries differ: missing={missing}, extra={extra}"
        )
    for relative, left_path in left_nodes.items():
        _compare_entry(
            relative,
            left_path,
            right_nodes[relative],
            allow_installed_sandbox_mode,
        )
