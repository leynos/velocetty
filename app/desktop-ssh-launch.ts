/** @file Compose a window-scoped SSH activation port from its session factory.
 * startup.mts uses createDesktopSshLaunchPortFactory to connect window-activation to the session factory and observe
 * early exits.
 */
import type Session from './session';
import type {sessionExtraOptions} from '@shared/types/common';
import type {SshDestination} from './utils/ssh-address';
import type {SshLaunch} from './openssh-adapter';

type SessionOptions = ConstructorParameters<typeof Session>[0] & Omit<sessionExtraOptions, 'profile'>;
export type SshStartupSession = Readonly<{
  once: (eventName: 'ssh startup exit', listener: (elapsedMs: number) => void) => void;
}>;
export type DesktopSshLaunchPort = Readonly<{
  launch: (destination: SshDestination) => void;
  failed: () => void;
  startupExit: (elapsedMs: number) => void;
}>;
export type DesktopSshSessionFactoryPorts<
  TOptions extends SessionOptions = SessionOptions,
  TSession extends SshStartupSession = Session
> = Readonly<{
  createOptions: () => TOptions;
  createSession: (options: TOptions & SshLaunch) => TSession;
  attachSession: (session: TSession, options: TOptions & SshLaunch) => void;
  failed: () => void;
}>;
export type DesktopSshLaunchPortFactory = <
  TOptions extends SessionOptions = SessionOptions,
  TSession extends SshStartupSession = Session
>(
  ports: DesktopSshSessionFactoryPorts<TOptions, TSession>
) => DesktopSshLaunchPort;
export type DesktopSshLaunchFactoryDependencies = Readonly<{
  build: (destination: SshDestination) => SshLaunch;
  startupExit: (elapsedMs: number) => void;
}>;

/** Example: a window launch port applies SSH options through the same session factory as local sessions. */
export function createDesktopSshLaunchPortFactory({
  build,
  startupExit
}: DesktopSshLaunchFactoryDependencies): DesktopSshLaunchPortFactory {
  return <TOptions extends SessionOptions, TSession extends SshStartupSession>({
    createOptions,
    createSession,
    attachSession,
    failed
  }: DesktopSshSessionFactoryPorts<TOptions, TSession>) => {
    const launch = (destination: SshDestination) => {
      const options = {...createOptions(), ...build(destination)};
      const session = createSession(options);
      session.once('ssh startup exit', startupExit);
      attachSession(session, options);
    };
    return {launch, failed, startupExit};
  };
}
