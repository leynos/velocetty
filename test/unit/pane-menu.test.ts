/** @file Native menu labels and click routing across tab reorders. */
import {expect, mock, test} from 'bun:test';
import {paneMenuItems, readPaneMenu} from '../../app/ui/pane-menu';
import type {PaneMove} from '@shared/types/common';

test('the same title is distinguishable by number and cannot create a menu mnemonic', () => {
  const moves: PaneMove[] = [];
  const send = (move: PaneMove) => moves.push(move);
  const pane = {uid: 'pane', source: 'source', selection: ''};
  expect(paneMenuItems({...pane, destinations: []}, send)).toEqual([]);
  const destinations = [2, 3].map((number) => ({number, target: `root-${number}`, title: 'a&b'}));
  const [item] = paneMenuItems({...pane, destinations}, send);
  expect(item.label).toBe('Send to');
  const {submenu} = item;
  if (!Array.isArray(submenu)) throw new Error('Missing destination items');
  expect(submenu.map(({label}) => label)).toEqual(['2 — a&&b', '3 — a&&b']);
  const click = submenu[1].click;
  if (!click) throw new Error('Missing move action');
  Reflect.apply(click, undefined, []);
  expect(moves).toEqual([{uid: 'pane', source: 'source', target: 'root-3'}]);
});

test('legacy and malformed requests cannot offer an unintended destination', () => {
  const send = mock();
  expect(readPaneMenu('selected', send)).toEqual({selection: 'selected', sendTo: []});
  expect(readPaneMenu({selection: '', uid: 'pane', source: 'root', destinations: [null]}, send).sendTo).toEqual([]);
  expect(send).not.toHaveBeenCalled();
});

test('a captured link retains the destinations of the clicked pane', () => {
  const request = {
    uid: 'pane',
    source: 'source',
    selection: '',
    link: {url: 'https://example.org/'},
    destinations: [{target: 'other', number: 2, title: 'Logs'}]
  };
  expect(readPaneMenu(request, mock()).sendTo[0]?.label).toBe('Send to');
});
