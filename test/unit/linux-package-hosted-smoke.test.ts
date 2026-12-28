/** @file Keep the disposable-host package launch smoke wired into CI. */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';

type WorkflowStep = {
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
};

type WorkflowJob = {
  if?: string;
  needs?: string;
  'runs-on'?: string;
  steps: WorkflowStep[];
};

// SAFETY: these test types describe the job fields asserted below; actionlint
// validates the complete workflow structure and GitHub expression syntax.
const workflow = Bun.YAML.parse(readFileSync('.github/workflows/nodejs.yml', 'utf8')) as {
  jobs: Record<string, WorkflowJob>;
};
const hostedLaunch = workflow.jobs['linux-package-sandboxed-launch'];
const packageBuild = workflow.jobs.build;
const deepLinux = workflow.jobs['e2e-deep-linux'];

test('stages an x64 Debian package for the launch job', () => {
  expect(packageBuild.steps.some((step) => step.run?.includes('bun bin/package-linux.ts x64'))).toBe(true);
  const upload = packageBuild.steps.find((step) => step.name === 'Upload Debian package for sandboxed launch smoke');
  expect(upload?.with).toMatchObject({
    name: 'linux-package-sandbox-smoke',
    path: 'dist/Hyper-*-x64.deb'
  });
});

test('launches the staged package on a separate hosted VM', () => {
  expect(hostedLaunch).toMatchObject({
    if: "github.event_name == 'pull_request' || github.event_name == 'push'",
    needs: 'build',
    'runs-on': 'ubuntu-latest'
  });
  const download = hostedLaunch.steps.find((step) => step.name === 'Download Debian package');
  expect(download?.uses).toStartWith('actions/download-artifact@');
  expect(download?.with).toMatchObject({name: 'linux-package-sandbox-smoke'});
  expect(hostedLaunch.steps.some((step) => step.run?.includes('linux-package-installed-vm.sh'))).toBe(true);
});

test('keeps both container package install and removal checks', () => {
  expect(deepLinux.steps.some((step) => step.run?.includes('linux-package-installed.sh'))).toBe(true);
  const containerRunner = readFileSync('test/e2e/linux-package-installed.sh', 'utf8');
  expect(containerRunner).toContain('for format in deb rpm; do');
  const containerSmoke = readFileSync('test/e2e/linux-package-installed-container.sh', 'utf8');
  expect(containerSmoke).toContain('dpkg -i /package.deb');
  expect(containerSmoke).toContain('rpm -i /package.rpm');
  expect(containerSmoke).toContain('dpkg --purge hyper');
  expect(containerSmoke).toContain('rpm -e hyper');
  expect(containerSmoke).not.toContain('/opt/Hyper/hyper');
  expect(containerSmoke).toContain('/usr/bin/hyper version');
});

test('host smoke requires the packaged sandbox helper and a normal app launch', () => {
  const smoke = readFileSync('test/e2e/linux-package-installed-vm.sh', 'utf8');
  expect(smoke).toContain('test "$(id -u)" -ne 0');
  expect(smoke).toContain("'4755 root:root'");
  expect(smoke).toContain('xvfb-run -a /opt/Hyper/hyper --disable-gpu');
  expect(smoke).toContain("grep -F '[e2e] renderer-ready'");
  expect(smoke).toContain('apt-get purge --yes hyper');
  expect(smoke).not.toContain('--no-sandbox');
  expect(smoke).not.toContain('chmod ');
  expect(smoke).not.toContain('chown ');
});
