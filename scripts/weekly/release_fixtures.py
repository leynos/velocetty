"""Share local package receipts and the release double across offline tests."""

import json
from dataclasses import asdict, replace
from pathlib import Path

import publish
from artifacts import digest
from policy import ChecksumManifest, WeeklyRelease
from release_api import parse_manifest
from test_policy import SHA, matrix, release

BUILD = publish.Build("example/repo", "https://example.invalid", "123", SHA)
CONTEXT = publish.PublicationContext(BUILD)


def downloads(root: Path) -> None:
    """Write package bytes and receipts beneath ``root`` for offline tests.

    Parameters
    ----------
    root : Path
        Parent directory for one folder per platform and architecture.

    Returns
    -------
    None
        Package files and updated ``receipt.json`` files are written in place.

    Raises
    ------
    OSError
        If a fixture file cannot be read or written.
    json.JSONDecodeError
        If an existing receipt file does not contain valid JSON.
    """
    for item in matrix():
        folder = root / f"{item.platform}-{item.arch}"
        folder.mkdir(parents=True, exist_ok=True)
        file = folder / item.name
        file.write_bytes(item.name.encode())
        record = replace(item, checksum=digest(file))
        receipt = folder / "receipt.json"
        items = json.loads(receipt.read_text()) if receipt.exists() else []
        receipt.write_text(json.dumps([*items, asdict(record)]))


def checksum_content(item: WeeklyRelease) -> str:
    """Render package digests as checksum-file content, excluding itself.

    Parameters
    ----------
    item : WeeklyRelease
        Snapshot whose non-checksum assets are rendered.

    Returns
    -------
    str
        One ``digest  filename`` line per package asset, in stored order.
    """
    return "".join(
        f"{digest}  {name}\n" for name, digest in item.assets if name != "SHA256SUMS"
    )


class FakeReleases:
    """Model release mutations without exposing GitHub CLI argument details.

    Attributes
    ----------
    items : list[WeeklyRelease]
        Current mock release snapshots.
    changes : list[tuple[str, str | int]]
        Recorded semantic operations and their tag or identity.
    moved : set[str]
        Tags whose target lookup returns a different commit.
    interrupt : bool
        Whether the next deletion raises after changing mock state.
    manifests : dict[int, str]
        Checksum-file contents keyed by release identity.
    """

    def __init__(self, items: list[WeeklyRelease]) -> None:
        """Initialize snapshots and checksum contents from existing assets.

        Parameters
        ----------
        items : list[WeeklyRelease]
            Initial release snapshots used by the fake service.

        Returns
        -------
        None
        """
        self.items = items
        self.changes: list[tuple[str, str | int]] = []
        self.moved: set[str] = set()
        self.interrupt = False
        self.manifests = {item.identity: checksum_content(item) for item in items}

    def releases(self) -> list[WeeklyRelease]:
        """Return snapshots in a stable but non-service ordering.

        Returns
        -------
        list[WeeklyRelease]
            Even-indexed releases followed by odd-indexed releases.
        """
        return [*self.items[::2], *self.items[1::2]]

    def checksum_manifest(self, identity: int) -> ChecksumManifest:
        """Parse the stored checksum file for one release identity.

        Parameters
        ----------
        identity : int
            Release identity whose checksum content is requested.

        Returns
        -------
        ChecksumManifest
            Parsed entries and digest of the original checksum content.

        Raises
        ------
        KeyError
            If no checksum content is stored for ``identity``.
        ValueError
            If the stored checksum content is malformed.
        """
        return parse_manifest(self.manifests[identity])

    def target(self, tag: str) -> str:
        """Return the expected commit unless ``tag`` was marked as moved.

        Parameters
        ----------
        tag : str
            Release tag whose target is requested.

        Returns
        -------
        str
            The fixed fixture SHA, or a different SHA for a moved tag.
        """
        return "b" * 40 if tag in self.moved else SHA

    def tag_exists(self, tag: str) -> bool:
        """Report that the fake service has no independently existing tags.

        Parameters
        ----------
        tag : str
            Tag queried by the publication workflow.

        Returns
        -------
        bool
            Always false for this release double.
        """
        return False

    def create_draft(self, tag: str, sha: str, notes: str) -> None:
        """Record a draft request and append the standard empty fixture release.

        Parameters
        ----------
        tag : str
            Requested release tag, recorded in ``changes``.
        sha : str
            Requested commit; fixture contents use the shared ``SHA`` value.
        notes : str
            Draft notes accepted by the publication interface.

        Returns
        -------
        None
        """
        self.changes.append(("draft", tag))
        item = replace(release(0), published=False, assets=())
        self.items.append(item)
        self.manifests[item.identity] = ""

    def upload(self, tag: str, files: tuple[Path, ...]) -> None:
        """Record an upload and replace the first snapshot's assets from files.

        Parameters
        ----------
        tag : str
            Release tag recorded for the upload operation.
        files : tuple[Path, ...]
            Package files and the ``SHA256SUMS`` file to digest.

        Returns
        -------
        None

        Raises
        ------
        OSError
            If an asset file cannot be read.
        StopIteration
            If ``files`` contains no ``SHA256SUMS`` file.
        IndexError
            If the fake service has no release snapshot to update.
        """
        self.changes.append(("upload", tag))
        assets = tuple(sorted((file.name, digest(file)) for file in files))
        self.items[0] = replace(self.items[0], assets=assets)
        self.manifests[self.items[0].identity] = next(
            file.read_text(encoding="utf-8")
            for file in files
            if file.name == "SHA256SUMS"
        )

    def publish(self, tag: str) -> None:
        """Record publication and mark the first snapshot as published.

        Parameters
        ----------
        tag : str
            Release tag recorded for the publication operation.

        Returns
        -------
        None

        Raises
        ------
        IndexError
            If the fake service has no release snapshot.
        """
        self.changes.append(("publish", tag))
        self.items[0] = replace(self.items[0], published=True)

    def restore_draft(self, identity: int) -> None:
        """Record restoration and mark the matching release as a draft.

        Parameters
        ----------
        identity : int
            Release snapshot to restore as unpublished.

        Returns
        -------
        None

        Raises
        ------
        ValueError
            If no snapshot has the requested identity.
        """
        self.changes.append(("restore-draft", identity))
        for index, item in enumerate(self.items):
            if item.identity == identity:
                self.items[index] = replace(item, published=False)
                return
        raise ValueError(f"Missing release identity: {identity}")

    def delete(self, tag: str) -> None:
        """Delete matching snapshots, optionally interrupting after mutation.

        Parameters
        ----------
        tag : str
            Release tag to remove from the fixture.

        Returns
        -------
        None

        Raises
        ------
        TimeoutError
            If ``interrupt`` was set; deletion occurs before it is raised.
        """
        self.items = [item for item in self.items if item.tag != tag]
        self.changes.append(("remove", tag))
        if self.interrupt:
            self.interrupt = False
            raise TimeoutError
