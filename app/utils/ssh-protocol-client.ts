/** @file Preserves production SSH protocol registration and CLI setup through explicit host ports. */
export type SshProtocolClientPorts = Readonly<{
  isDev: boolean;
  getDefaultSSHApp(): boolean | undefined;
  isDefaultProtocolClient(scheme: string): boolean;
  setAsDefaultProtocolClient(scheme: string): boolean;
  removeAsDefaultProtocolClient(scheme: string): boolean;
  log(message: string): void;
  installCLI(withNotification: boolean): void;
}>;

/** Leaves development launches untouched and reconciles production registration before CLI setup.
 * Synchronous adapter failures propagate, preserving startup's existing error boundary.
 * Example: configureSshProtocolClient(ports) registers SSH when requested and installs the CLI with false.
 */
export function configureSshProtocolClient(ports: SshProtocolClientPorts): void {
  if (ports.isDev) return;
  if (ports.getDefaultSSHApp() && !ports.isDefaultProtocolClient('ssh')) {
    ports.log('Setting Hyper as default client for ssh:// protocol');
    ports.setAsDefaultProtocolClient('ssh');
  } else if (!ports.getDefaultSSHApp() && ports.isDefaultProtocolClient('ssh')) {
    ports.log('Removing Hyper from default client for ssh:// protocol');
    ports.removeAsDefaultProtocolClient('ssh');
  }
  ports.installCLI(false);
}
