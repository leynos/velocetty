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
profile=$(mktemp -d "$PWD/target/profile.XXXXXXXX")
timeout 150 xvfb-run -a node_modules/electron/dist/electron \
  --no-sandbox --user-data-dir="$profile" --use-angle=swiftshader \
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

The 28 December 2026 repeat on Ibara under Xvfb used a separate profile and the
same runtime versions. The shell and mounted terminal agreed at both sizes,
initially 16 rows by 57 columns and then 17 rows by 76 columns in the 650 × 400
window. Initial geometry varies with the display. The probe waits for the
renderer grid to change, then compares the live PTY dimensions with the mounted
grid. An arbitrary change in the shell dimensions cannot pass.
