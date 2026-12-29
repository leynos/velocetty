"""Hash native job outputs and read receipts for publish.py without changing downloaded files."""

import json
from hashlib import file_digest, sha256
from pathlib import Path

from policy import Package, manifest, require
from release_ports import Upload


def digest(path: Path) -> str:
    """Return a SHA256 digest after validating one package file.

    Parameters
    ----------
    path : Path
        Regular, nonempty package file to hash.

    Returns
    -------
    str
        Lowercase hexadecimal SHA256 digest.

    Raises
    ------
    ValueError
        The path is a symbolic link, is not a regular file or is empty.
    OSError
        The file cannot be read.

    Examples
    --------
    ``digest(Path("Velocetty.zip"))`` returns the file's SHA256 digest.
    """
    require(not path.is_symlink() and path.is_file(), f"Unexpected artifact: {path}")
    require(path.stat().st_size, f"Empty package: {path}")
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def read_receipt(item: Path) -> list[Package]:
    """Read a nonempty package receipt produced by one matrix job.

    Parameters
    ----------
    item : Path
        JSON receipt path to read.

    Returns
    -------
    list[Package]
        Package records in receipt order.

    Raises
    ------
    OSError
        The receipt cannot be read.
    ValueError, TypeError
        The JSON is invalid, empty, or does not contain valid package records.

    Examples
    --------
    ``read_receipt(Path("receipt.json"))`` returns the job's package records.
    """
    records = json.loads(item.read_text(encoding="utf-8"))
    require(isinstance(records, list) and records, f"Invalid receipt: {item}")
    return [Package(**record) for record in records]


def collect_packages(root: Path) -> tuple[dict[str, Path], list[Package]]:
    """Collect package files and receipts from downloaded job directories.

    Parameters
    ----------
    root : Path
        Directory containing one directory per downloaded job artifact.

    Returns
    -------
    tuple[dict[str, Path], list[Package]]
        Package paths keyed by filename and all receipt records.

    Raises
    ------
    OSError
        The artifact tree cannot be read.
    ValueError
        A symbolic link, unexpected entry or duplicate package is found, or
        a receipt is invalid.

    Examples
    --------
    ``collect_packages(Path("artifacts"))`` returns paths and receipt records.
    """
    files = {}
    receipts = []
    for folder in sorted(root.iterdir()):
        require(
            not folder.is_symlink() and folder.is_dir(),
            f"Unexpected artifact: {folder}",
        )
        for item in sorted(folder.iterdir()):
            require(
                not item.is_symlink() and item.is_file(), f"Unexpected artifact: {item}"
            )
            if item.suffix == ".json":
                receipts.extend(read_receipt(item))
            else:
                require(item.name not in files, f"Duplicate package: {item.name}")
                files[item.name] = item
    return files, receipts


def upload_set(root: Path, tag: str, sha: str) -> Upload:
    """Build the upload manifest from packages and job receipts.

    Parameters
    ----------
    root : Path
        Directory containing downloaded packages and job receipts.
    tag : str
        Weekly release tag that the receipt set must match.
    sha : str
        Forty-character commit associated with the build.

    Returns
    -------
    Upload
        Package paths, manifest bytes and expected asset digests.

    Raises
    ------
    OSError
        A package or receipt cannot be read.
    ValueError, TypeError
        The artifact set, receipts or manifest do not pass policy validation.

    Notes
    -----
    Package files are read for hashing but are not copied or modified.

    Examples
    --------
    ``upload_set(Path("artifacts"), tag, sha)`` prepares the matching release.
    """
    files, receipts = collect_packages(root)
    hashes = {name: digest(path) for name, path in files.items()}
    entries = manifest(receipts, hashes, tag, sha)
    sums = "".join(
        sorted(f"{digest}  {name}\n" for name, digest in entries.items())
    ).encode()
    hashes["SHA256SUMS"] = sha256(sums).hexdigest()
    return Upload(
        tuple(files),
        sums,
        hashes,
    )


def verified_paths(root: Path, upload: Upload) -> tuple[Path, ...]:
    """Resolve the original package names immediately before transport.

    Parameters
    ----------
    root : Path
        Downloaded job directories.
    upload : Upload
        Approved names and digests.
    Returns
    -------
    tuple[Path, ...]
        Verified files in manifest order.
    Raises
    ------
    ValueError, KeyError
        The package set or a digest changed.
    OSError
        A local package could not be read.

    Example: ``verified_paths(root, upload)`` rejects a replaced package.
    """
    paths, _ = collect_packages(root)
    require(set(paths) == set(upload.names), "Package names changed before upload")
    for name, path in paths.items():
        require(digest(path) == upload.expected[name], "Package changed before upload")
    return tuple(paths[name] for name in upload.names)
