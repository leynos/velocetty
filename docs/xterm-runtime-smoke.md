# Verify the Electron runtime before migrating xterm

Use the [5.3 replay baseline](baud-to-the-bone-baseline.md) for parser and
presentation comparisons. Keep that checkout available. The disposable fixture
below exercises xterm 6 independently of application integration. Run from the
worktree root after preparing the locked Electron installation.

```bash
mkdir -p target/fixture
cp test/runtime-smoke/{fixture.html,fixture.js,main.mjs} target/fixture/
(
  cd target/fixture
  echo '{"private":true}' > package.json
  bun add --ignore-scripts --exact @xterm/xterm@6.0.0 @xterm/addon-webgl@0.19.0
  bun build fixture.js --outfile bundle.js
)
timeout 150 xvfb-run -a node_modules/electron/dist/electron \
  --no-sandbox --user-data-dir="$PWD/target/profile" --use-angle=swiftshader \
  target/fixture/main.mjs
timeout 135 xvfb-run -a bun test/runtime-smoke/packaged.ts "$PWD/dist/linux-unpacked/hyper"
```

Run only with trusted local inputs. The second command needs a staged Linux
application with native modules built for the pinned Electron ABI. Use a clean
profile directory for each comparison. Production manifests and dependency
resolutions stay unchanged.

On Linux x64, Electron 45.2.1 reported Chromium 156.0.8078.75. The scoped
fixture found the DOM renderer, activated WebGL, resized to 50 columns and read
back the text written across the transition. Chromium warned about deprecated
automatic fallback to software WebGL. This test covers SwiftShader only. No
Electron upgrade was needed.

The 5.3 packaged binary launched with electron-mksnapshot 45.2.1 and node-pty
1.1.0. Bash reported 16 rows by 62 columns through the PTY before the resize
and 17 by 76 afterwards. Exiting Bash closed the window. The test selects a
clean Bash session without profile scripts. An earlier probe using the default
shell timed out waiting for dimensions.

## Scoped 5.5 checkpoint

The renderer and snapshot now use one scoped package family. Plug-ins which
import xterm types should use `@xterm/xterm`. Canvas remains the fallback and
Unicode 11 stays active. Run `xvfb-run -a bun test/runtime-smoke/addons.ts`
after building the Electron entry. This checks fit, selection, search, link
detection, ligature registration and sixel storage under the application
policy. It does not establish font shaping, link activation safety or image
resource limits.

On Linux with SwiftShader, the 12 by 4 trace retained the 5.3 cell hashes at
all four checkpoints. Screen height changed from 71 to 68 pixels at 161 pixels
wide. The scoped fixture therefore records separate picture hashes and still
uses the original cell assertions. An early run captured the previous frame
twice after the parser had reached the sentinel. Another observed a late fit
changing the grid. The harness now lets the initial fit settle, observes a
render event and saves discrepancies. Eight fresh launches per version passed
when alternating the matching Electron binaries and application entries. This
comparison cannot isolate the cause of the earlier stale frame.

## Built-in DOM fallback on scoped 5.5

After the package checkpoint, remove the Canvas add-on. Disposing WebGL
restores xterm's built-in DOM renderer. Retain the context cap, terminal
instance and parser across transitions. Transparent backgrounds use DOM. The
add-on smoke requests transparent WebGL, checks for DOM rows and retains the
sixel and ligature registration checks. It does not establish font shaping or
screen reader compatibility.

Run each command with a fresh output directory under an expiring scratch task.

```bash
xvfb-run -a bun test/replay/run.ts "$EVIDENCE/dom" trace dom
xvfb-run -a bun test/replay/run.ts "$EVIDENCE/webgl" trace webgl
xvfb-run -a bun test/replay/run.ts "$EVIDENCE/loss" loss webgl
xvfb-run -a bun test/replay/run.ts "$EVIDENCE/hidden" hidden webgl
xvfb-run -a bun test/replay/run.ts "$EVIDENCE/pool" over-pool webgl
```

On Linux Xvfb the original four parser signatures remained unchanged. The DOM
renderer has its own pixel hashes. Two independent repeat launches reproduced
them. SwiftShader retained the scoped 5.5 WebGL hashes. Three forced context
losses preserved the selection, cursor and scrollback through DOM fallback and
automatic WebGL retry. The hidden and over-pool probes recovered the final
sentinel. Hardware GPU, accessibility and native host coverage remain separate
qualification work.
