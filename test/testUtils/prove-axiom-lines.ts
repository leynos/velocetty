/**
 * @file Generate batches of trust-bearing Dafny lines for prove-guards.test.ts.
 * The expected declarations are independent of bin/prove.sh so widening the
 * admission list accidentally cannot change the test oracle.
 */
import fc from 'fast-check';

export const admittedAxioms: readonly string[] = [
  'function {:axiom} emptyUserKeymaps(): UserKeymaps',
  'function {:axiom} StringSplit(s: string, d: string): seq<string>'
];

const fragment = fc.string({minLength: 1, maxLength: 24, unit: fc.constantFrom(...String.raw`aZ_97:()[]<>\*? `)});
const whitespace = fc.string({minLength: 1, maxLength: 6, unit: fc.constantFrom(' ', '\t')});
const trustLine = fc
  .tuple(fragment, fc.constantFrom('{:axiom}', '{ : axiom }', '{:verify false}', 'assume'), fragment)
  .map(([before, construct, after]) => `${before} ${construct} ${after}`);

/**
 * Include every near-miss class in each batch, even with a small run budget.
 * For example, a leading colon must survive removal of the file and line fields.
 */
export const axiomBatch = fc
  .tuple(fragment, whitespace, fc.array(trustLine, {minLength: 4, maxLength: 24}))
  .map(([text, space, arbitrary]) => [
    ...admittedAxioms.flatMap((line) => [
      line,
      `${text}${line}`,
      `${line}${text}`,
      `${space}${line}`,
      `${line}${space}`,
      `${line} // ${text}`,
      `:${line}`,
      line.replace('function ', `function ${space}`)
    ]),
    'function {:axiom} OtherAxiom(): int',
    ...arbitrary
  ]);
