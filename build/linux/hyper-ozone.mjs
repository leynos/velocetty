/** @file Select WSLg Wayland before Electron starts. Shared between packaged and development entry points. */
import {createConnection} from 'node:net';
import path from 'node:path';

const WSLG_RUNTIME_DIR = '/mnt/wslg/runtime-dir';

function isLocalWsl(env) {
  if (!env.WSL_DISTRO_NAME || env.ELECTRON_RUN_AS_NODE) return false;
  if (env.WAYLAND_SOCKET !== undefined) return false;
  return !env.DISPLAY || /^:0(?:\.0)?$/.test(env.DISPLAY);
}

/** Example: --ozone-platform=x11 passes through the directory parser. */
export function isOzoneOverride(argument) {
  return displayFlag(argument) === 'supported';
}

function displayFlag(argument) {
  if (/^--ozone-platform=(x11|wayland|headless)$/.test(argument)) return 'supported';
  if (/^(?:--ozone-platform(?:=|$)|--headless(?:=|$))/.test(argument)) return 'reserved';
}

function separatorIndex(args) {
  const index = args.indexOf('--');
  return index === -1 ? args.length : index;
}

function hasExplicitDisplaySelection(args) {
  // A literal suffix cannot override Chromium's display selection.
  return args.slice(0, separatorIndex(args)).some((argument) => displayFlag(argument) !== undefined);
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

function unavailable(reason) {
  return {connected: false, reason};
}

function canConnect(socketPath) {
  // Linux sockaddr_un.sun_path has 108 bytes including the terminating NUL.
  if (Buffer.byteLength(socketPath) >= 108 || socketPath.includes('\0')) return unavailable('invalid-path');
  return new Promise((resolve) => {
    const socket = createConnection({path: socketPath});
    const finish = (connected) => {
      socket.destroy();
      resolve(connected);
    };
    socket.once('connect', () => finish({connected: true}));
    socket.once('error', (error) => {
      const reason = ['ENOENT', 'ECONNREFUSED', 'EACCES'].includes(error.code) ? error.code : 'unavailable';
      finish(unavailable(reason));
    });
    socket.setTimeout(500, () => finish(unavailable('timeout')));
  });
}

function selectWayland(env, args) {
  const index = separatorIndex(args);
  return {args: [...args.slice(0, index), '--ozone-platform=wayland', ...args.slice(index)], env};
}

/**
 * Probe the configured socket and, if eligible, the WSLg default.
 * Example: resolveDisplayLaunch(env, args) returns a launch-only environment
 * when WSLg exposes its default socket outside the inherited runtime directory.
 */
export async function resolveDisplayLaunch(env, args, options) {
  const runtimeDir = options?.fallbackRuntimeDir ?? WSLG_RUNTIME_DIR;
  const connect = options?.canConnect ?? canConnect;
  const socket = candidateSocket(env, args);
  const alternate = fallbackSocket(env, args, runtimeDir);
  const candidates = new Set([socket, alternate].filter(Boolean));
  let failure;
  for (const candidate of candidates) {
    const result = await connect(candidate);
    if (result.connected) {
      const childEnv = candidate === socket ? env : {...env, WAYLAND_DISPLAY: candidate};
      return selectWayland(childEnv, args);
    }
    failure = result.reason;
  }
  return failure ? {args, env, failure} : {args, env};
}
