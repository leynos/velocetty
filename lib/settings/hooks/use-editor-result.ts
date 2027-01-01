/**
 * @file Track config-editor results for the Settings container.
 *
 * `useEditorResult` subscribes to the `config editor result` transport event
 * consumed by `lib/containers/settings.tsx`. It keeps a dismissible local
 * result independent of global notifications and clears it on a new request.
 */
import {useEffect, useState} from 'react';

export type ConfigEditorResultTransport = Readonly<{
  on: (event: 'config editor result', listener: (payload: {opened: boolean}) => void) => void;
  off: (event: 'config editor result', listener: (payload: {opened: boolean}) => void) => void;
}>;

/**
 * Subscribe to editor results and keep the Settings message independent of global notifications.
 *
 * @example Use the returned request callback to clear an old result before dispatching a new request.
 */
export const useEditorResult = (onRequest: () => void, transport: ConfigEditorResultTransport) => {
  const [opened, setOpened] = useState<boolean | null>(null);

  useEffect(() => {
    const onResult = (result: {opened: boolean}) => setOpened(result.opened);
    transport.on('config editor result', onResult);
    return () => transport.off('config editor result', onResult);
  }, [transport]);

  return {
    opened,
    requestOpen: () => {
      setOpened(null);
      onRequest();
    },
    dismiss: () => setOpened(null)
  };
};
