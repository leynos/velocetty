"""Hash native job outputs and read receipts for publish.py without changing downloaded files."""

import json
from dataclasses import dataclass
from hashlib import file_digest, sha256
from pathlib import Path

from policy import Package, manifest, require


def digest(path: Path) -> str:
    """Stream a nonempty regular package after rejecting symbolic links."""
    require(not path.is_symlink() and path.is_file(), f"Unexpected artifact: {path}")
    require(path.stat().st_size, f"Empty package: {path}")
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


@dataclass(frozen=True)
class Upload:
    """Write the manifest only after local evidence passes validation."""

    files: tuple[Path, ...]
    sums: bytes
    expected: dict[str, str]


def read_receipt(item: Path) -> list[Package]:
    """Reject an empty job receipt before collecting the matrix."""
    records = json.loads(item.read_text(encoding="utf-8"))
    require(isinstance(records, list) and records, f"Invalid receipt: {item}")
    return [Package(**record) for record in records]


def collect_packages(root: Path):
    """Reject links, unexpected nesting and collisions across downloaded jobs."""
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
    """Calculate digests and the manifest without staging a second package copy."""
    files, receipts = collect_packages(root)
    hashes = {name: digest(path) for name, path in files.items()}
    entries = manifest(receipts, hashes, tag, sha)
    sums = "".join(
        sorted(f"{digest}  {name}\n" for name, digest in entries.items())
    ).encode()
    hashes["SHA256SUMS"] = sha256(sums).hexdigest()
    return Upload(
        tuple(files.values()),
        sums,
        {name: "sha256:" + value for name, value in hashes.items()},
    )
