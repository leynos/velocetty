/** @file Select WSLg Wayland before Electron starts. Shared between packaged and development entry points. */
import {createConnection} from 'node:net';
import path from 'node:path';

function isLocalWsl(env) {
  if (!env.WSL_DISTRO_NAME || env.ELECTRON_RUN_AS_NODE) return false;
  return !env.DISPLAY || /^:0(?:\.0)?$/.test(env.DISPLAY);
}

/** Example: a remote X display or an explicit headless launch has no WSLg candidate. */
export function candidateSocket(env, args) {
  if (!isLocalWsl(env) || !env.WAYLAND_DISPLAY) return;
  if (args.some((arg) => /^(?:--ozone-platform(?:=|$)|--headless(?:=|$)|--$)/.test(arg))) return;
  if (path.isAbsolute(env.WAYLAND_DISPLAY)) return env.WAYLAND_DISPLAY;
  if (env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR))
    return path.join(env.XDG_RUNTIME_DIR, env.WAYLAND_DISPLAY);
}

function canConnect(socketPath) {
  // Linux sockaddr_un.sun_path has 108 bytes including the terminating NUL.
  if (Buffer.byteLength(socketPath) >= 108 || socketPath.includes('\0')) return false;
  return new Promise((resolve) => {
    const socket = createConnection({path: socketPath});
    const finish = (connected) => {
      socket.destroy();
      resolve(connected);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });
}

/** Example: retain the leading directory in ['workspace', '--ozone-platform=wayland']. */
export async function displayArguments(env, args) {
  const socket = candidateSocket(env, args);
  if (!socket || !(await canConnect(socket))) return args;
  return [...args, '--ozone-platform=wayland'];
}
