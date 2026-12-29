"""Share local package receipts and the release double across offline tests."""

import json
from dataclasses import asdict, replace
from pathlib import Path

import publish
from artifacts import digest
from release_api import parse_manifest
from test_policy import SHA, matrix, release

BUILD = publish.Build("example/repo", "https://example.invalid", "123", SHA)
CONTEXT = publish.PublicationContext(BUILD)


def downloads(root: Path):
    """Use real receipt bytes and packages in temporary download directories."""
    for item in matrix():
        folder = root / f"{item.platform}-{item.arch}"
        folder.mkdir(parents=True, exist_ok=True)
        file = folder / item.name
        file.write_bytes(item.name.encode())
        record = replace(item, checksum=digest(file))
        receipt = folder / "receipt.json"
        items = json.loads(receipt.read_text()) if receipt.exists() else []
        receipt.write_text(json.dumps([*items, asdict(record)]))


def checksum_content(item) -> str:
    return "".join(
        f"{digest}  {name}\n" for name, digest in item.assets if name != "SHA256SUMS"
    )


class FakeReleases:
    """Record semantic mutations independently of the GitHub CLI argument format."""

    def __init__(self, items):
        self.items = items
        self.changes = []
        self.moved = set()
        self.interrupt = False
        self.manifests = {item.identity: checksum_content(item) for item in items}

    def releases(self):
        return [*self.items[::2], *self.items[1::2]]

    def checksum_manifest(self, identity):
        return parse_manifest(self.manifests[identity])

    def target(self, tag):
        return "b" * 40 if tag in self.moved else SHA

    def tag_exists(self, tag):
        return False

    def create_draft(self, tag, sha, notes):
        self.changes.append(("draft", tag))
        item = replace(release(0), published=False, assets=())
        self.items.append(item)
        self.manifests[item.identity] = ""

    def upload(self, tag, files):
        self.changes.append(("upload", tag))
        assets = tuple(sorted((file.name, digest(file)) for file in files))
        self.items[0] = replace(self.items[0], assets=assets)
        self.manifests[self.items[0].identity] = next(
            file.read_text(encoding="utf-8")
            for file in files
            if file.name == "SHA256SUMS"
        )

    def publish(self, tag):
        self.changes.append(("publish", tag))
        self.items[0] = replace(self.items[0], published=True)

    def restore_draft(self, identity):
        self.changes.append(("restore-draft", identity))
        for index, item in enumerate(self.items):
            if item.identity == identity:
                self.items[index] = replace(item, published=False)
                return
        raise ValueError(f"Missing release identity: {identity}")

    def delete(self, tag):
        self.items = [item for item in self.items if item.tag != tag]
        self.changes.append(("remove", tag))
        if self.interrupt:
            self.interrupt = False
            raise TimeoutError
