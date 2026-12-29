/** @file Pin the public plug-in surface to the scoped terminal declarations. */
import type {FitAddon} from '@xterm/addon-fit';
import type {SearchAddon} from '@xterm/addon-search';
import type {FontWeight, IWindowsPty, Terminal} from '@xterm/xterm';
import {expectTypeOf, test} from 'bun:test';
import type {TermProps} from '../../typings/hyper';

// The legacy modules no longer resolve. The runtime manifest test guards against reintroducing them.
test('plug-in terminal props expose the scoped package types', () => {
  expectTypeOf<TermProps['term']>().toEqualTypeOf<Terminal | null>();
  expectTypeOf<TermProps['fontWeight']>().toEqualTypeOf<FontWeight>();
  expectTypeOf<TermProps['fontWeightBold']>().toEqualTypeOf<FontWeight>();
  expectTypeOf<TermProps['windowsPty']>().toEqualTypeOf<IWindowsPty | undefined>();
  expectTypeOf<TermProps['fitAddon']>().toEqualTypeOf<FitAddon | null>();
  expectTypeOf<TermProps['searchAddon']>().toEqualTypeOf<SearchAddon | null>();
});
