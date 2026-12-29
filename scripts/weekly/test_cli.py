"""Run the real weekly release CLIs against a file-backed, offline GitHub substitute."""

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from artifacts import upload_set
from release_fixtures import downloads
from release_ports import MARKER
from test_policy import SHA, TAG, release

# Keep PATH restricted to the fixture. No installed executable or credentials
# are available to the subprocess, even when run on a maintainer's machine.
FAKE = """
import json
import sys
from pathlib import Path

source=Path('releases.json')
items=json.loads(source.read_text())
args=sys.argv[1:]
if args[0]=='api' and '--paginate' in args and '--slurp' in args:
    print(json.dumps([items[1::2],items[::2]]))
elif args[0]=='api' and '/assets?per_page=100' in args[1]:
    identity=int(args[1].split('/releases/',1)[1].split('/assets',1)[0])
    release=next(r for r in items if r['id']==identity)
    print(json.dumps([{'id':identity+1000,'name':'SHA256SUMS','state':'uploaded'}]))
elif args[0]=='api' and any('/releases/assets/' in arg for arg in args):
    asset_path=next(arg for arg in args if '/releases/assets/' in arg)
    identity=int(asset_path.rsplit('/',1)[1])-1000
    release=next(r for r in items if r['id']==identity)
    sys.stdout.write(''.join(f"{asset['digest'][7:]}  {asset['name']}\\n" for asset in release['assets'] if asset['name']!='SHA256SUMS'))
elif args[0]=='api' and '/git/matching-refs/tags/' in args[1]:
    prefix=args[1].split('/git/matching-refs/',1)[1]
    print(json.dumps([{'ref':'refs/tags/'+r['tag_name'],'object':{'sha':r['target_commitish']}}
                      for r in items if ('tags/'+r['tag_name']).startswith(prefix)]))
elif args[:2]==['release','delete'] and '--cleanup-tag' in args and '--yes' in args:
    source.write_text(json.dumps([r for r in items if r['tag_name']!=args[2]]))
else:
    sys.exit('unexpected fake operation')
"""


def payload(index: int) -> dict[str, object]:
    item = release(index)
    return {
        "id": index,
        "tag_name": item.tag,
        "target_commitish": SHA,
        "draft": False,
        "prerelease": True,
        "author": {"login": "github-actions[bot]"},
        "body": MARKER + "\nnotes",
        "assets": [
            {"name": name, "state": "uploaded", "digest": "sha256:" + digest}
            for name, digest in item.assets
        ],
    }


@unittest.skipUnless(os.name == "posix", "Requires a POSIX executable fixture")
class OfflineCli(unittest.TestCase):
    def test_published_retry_checks_actual_package_bytes_without_writes(self) -> None:
        entry = Path(__file__).resolve().with_name("release_cli.py")
        with TemporaryDirectory() as folder:
            root = Path(folder)
            gh = root / "gh"
            gh.write_text(f"#!{sys.executable}\n" + FAKE)
            gh.chmod(0o700)
            artifacts = root / "artifacts"
            downloads(artifacts)
            upload = upload_set(artifacts, TAG, SHA)
            item = payload(0)
            item["assets"] = [
                {"name": name, "state": "uploaded", "digest": "sha256:" + digest}
                for name, digest in upload.expected.items()
            ]
            source = root / "releases.json"
            source.write_text(json.dumps([item]))
            result = subprocess.run(
                [sys.executable, str(entry), "publish", TAG],
                cwd=root,
                env={
                    "PATH": folder,
                    "GITHUB_REPOSITORY": "example/repo",
                    "GITHUB_SHA": SHA,
                    "GITHUB_SERVER_URL": "https://example.invalid",
                    "GITHUB_RUN_ID": "123",
                },
                capture_output=True,
                check=False,
                timeout=15,
            )
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertEqual(json.loads(source.read_text()), [item])

    def test_seventh_build_removes_oldest_only_and_retry_preserves_six(self) -> None:
        entry = Path(__file__).resolve().with_name("release_cli.py")
        with TemporaryDirectory() as folder:
            root = Path(folder)
            gh = root / "gh"
            gh.write_text(f"#!{sys.executable}\n" + FAKE)
            gh.chmod(0o700)
            source = root / "releases.json"
            items = [payload(index) for index in range(7)]
            source.write_text(json.dumps(items))
            for _ in range(2):
                result = subprocess.run(
                    [sys.executable, str(entry), "prune", TAG],
                    cwd=root,
                    env={"PATH": folder, "GITHUB_STEP_SUMMARY": "summary"},
                    capture_output=True,
                    check=False,
                    timeout=15,
                )
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                self.assertEqual(json.loads(source.read_text()), items[:6])
            self.assertEqual((root / "summary").read_text().count(": removed"), 1)
