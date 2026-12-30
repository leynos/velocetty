/** @file Exercises shell argument edits through the field store and JSON5 writer. */
import {expect, test} from 'bun:test';

import {createFieldStore, type FieldDefinition} from '../../lib/settings/field-store';
import {CONFIG_PATH, expectReadOnly, harnessWithFile, target} from '../testUtils/settings-service-harness';

const field: FieldDefinition = {
  id: 'core:shellArgs',
  target: target('shellArgs'),
  control: {kind: 'shell-arguments'}
};

const source = '{config: {shell: "wsl.exe", shellArgs: ["bash", "-l"]}}';

const createEditor = () => {
  const harness = harnessWithFile(source);
  const {service} = harness;
  const store = createFieldStore({
    fields: [field],
    gateway: {
      readSnapshot: async () => service.readSnapshot(),
      setValue: service.setValue,
      resetValue: service.resetValue,
      subscribe: () => () => {}
    }
  });
  store.refresh(service.readSnapshot());
  const submit = async (draft: string) => {
    store.setDraft(field.id, draft);
    store.submit(field.id);
    await store.whenIdle();
  };
  const state = () => store.getSnapshot().fields.get(field.id);
  return {harness, state, store, submit};
};

test('Preferences keeps each argument intact and distinguishes [] from reset', async () => {
  const {harness, state, store, submit} = createEditor();
  const readConfig = () => harness.service.readSnapshot().userValues;
  expect(state()?.draft).toBe('["bash","-l"]');
  const args = ['bash', '-c', 'echo "two words"', '', ' a ', String.raw`C:\Program Files`];
  await submit(JSON.stringify(args));
  expect(readConfig()).toEqual({shell: 'wsl.exe', shellArgs: args});
  expect(state()?.draft).toBe(JSON.stringify(args));
  await submit('[]');
  expect(readConfig().shellArgs).toEqual([]);
  expect(state()?.draft).toBe('[]');
  store.reset(field.id);
  await store.whenIdle();
  expect(readConfig()).toEqual({shell: 'wsl.exe'});
  expect(state()?.draft).toBe('["--login"]');
});

test('invalid shell argument drafts leave the file untouched and show an inline error', async () => {
  const {harness, state, submit} = createEditor();
  for (const raw of ['', 'bash -l', '["bash",]', '"bash"', '[false]', '[null]', String.raw`["a\u0000b"]`]) {
    await submit(raw);
    expect(state()?.errors).toEqual([{code: 'invalid-shell-arguments'}]);
    expect(state()?.draft).toBe(raw);
  }
  expectReadOnly(harness, CONFIG_PATH, source);
});

test('the service independently refuses invalid arguments supplied over IPC', async () => {
  const harness = harnessWithFile(source);
  for (const value of ['bash -l', [1], ['bash', null], [['bash']], ['a\0b']]) {
    const outcome = await harness.service.setValue(field.target, value);
    expect(outcome.kind).toBe('rejected');
  }
  expectReadOnly(harness, CONFIG_PATH, source);
});
