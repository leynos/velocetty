/** @file Separate directory launch options from terminal file insertion. */

type PathPorts = {
  start: (cwd?: string) => void;
  queueFile: (path: string) => void;
};

/** Example: openPath('/a b', true, ports) requests a session rooted at /a b without a write. */
export function openPath(path: string, directory: boolean, ports: PathPorts): void {
  if (directory) {
    ports.start(path);
    return;
  }
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path)) return;
  ports.queueFile(path);
  ports.start();
}
