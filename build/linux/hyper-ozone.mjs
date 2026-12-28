/** @file Select WSLg Wayland before Electron starts. Shared between packaged and development entry points. */
import {createConnection} from 'node:net';
import path from 'node:path';

const WSLG_RUNTIME_DIR = '/mnt/wslg/runtime-dir';

function isLocalWsl(env) {
  if (!env.WSL_DISTRO_NAME || env.ELECTRON_RUN_AS_NODE) return false;
  if (env.WAYLAND_SOCKET !== undefined) return false;
  return !env.DISPLAY || /^:0(?:\.0)?$/.test(env.DISPLAY);
}

function hasExplicitDisplaySelection(args) {
  return args.some((arg) => /^(?:--ozone-platform(?:=|$)|--headless(?:=|$)|--$)/.test(arg));
}

/** Example: a remote X display or an explicit headless launch has no WSLg candidate. */
export function candidateSocket(env, args) {
  if (!isLocalWsl(env) || !env.WAYLAND_DISPLAY) return;
  if (hasExplicitDisplaySelection(args)) return;
  if (path.isAbsolute(env.WAYLAND_DISPLAY)) return env.WAYLAND_DISPLAY;
  if (env.XDG_RUNTIME_DIR && path.isAbsolute(env.XDG_RUNTIME_DIR))
    return path.join(env.XDG_RUNTIME_DIR, env.WAYLAND_DISPLAY);
}

function fallbackSocket(env, args, runtimeDir) {
  if (!isLocalWsl(env) || env.WAYLAND_DISPLAY !== 'wayland-0') return;
  if (hasExplicitDisplaySelection(args) || !path.isAbsolute(runtimeDir)) return;
  return path.join(runtimeDir, env.WAYLAND_DISPLAY);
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

function selectWayland(env, args) {
  return {args: [...args, '--ozone-platform=wayland'], env};
}

async function canReachSocket(socket, connect) {
  if (!socket) return false;
  return connect(socket);
}

/**
 * Example: resolveDisplayLaunch(env, args) returns a launch-only environment
 * when WSLg exposes its default socket outside the inherited runtime directory.
 */
export async function resolveDisplayLaunch(env, args, options) {
  const runtimeDir = options?.fallbackRuntimeDir ?? WSLG_RUNTIME_DIR;
  const connect = options?.canConnect ?? canConnect;
  const socket = candidateSocket(env, args);
  if (await canReachSocket(socket, connect)) return selectWayland(env, args);

  const alternateSocket = fallbackSocket(env, args, runtimeDir);
  if (!alternateSocket) return {args, env};
  if (alternateSocket === socket) return {args, env};
  if (!(await canReachSocket(alternateSocket, connect))) return {args, env};

  return selectWayland({...env, WAYLAND_DISPLAY: alternateSocket}, args);
}
