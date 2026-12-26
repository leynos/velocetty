/** @file Attribute synchronous keyboard probe commands without exposing Electron IPC. */
import {isString} from '../shared/src/types/guards';
export function createPressRecorder(complete: () => void) {
  let active: {token: string | null; commands: string[]} | undefined;
  return {
    begin(token: string | null) {
      active = {token, commands: []};
    },
    tag(ev: string, data: unknown) {
      if (!active) return {};
      if (ev !== 'command' || !isString(data)) return {};
      active.commands.push(data);
      return {pressToken: active.token};
    },
    end() {
      const commands = active?.commands ?? [];
      active = undefined;
      complete();
      return commands;
    }
  };
}
