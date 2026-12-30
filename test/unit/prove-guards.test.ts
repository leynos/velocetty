/** @file Negative tests for `bin/prove.sh`, which must refuse a vacuous success. */
import {spawnSync} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';

import {expect, test} from 'bun:test';
import fc from 'fast-check';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
import {admittedAxioms, axiomBatch} from '../testUtils/prove-axiom-lines';
import {createFixture, type Fixture, withoutGitEnv, writeStub} from '../testUtils/prove-fixture';

/** The policy proof source the guard insists on seeing in the list. */
const POLICY_SOURCE = 'app/config/keybindings-policy.ts';

/** A generated artefact whose body carries no trust construct. */
const GENERATED_STUB = 'lemma Generated()\n  ensures true\n{\n}\n';

/** The rule line that opens and closes a generated artefact's module header. */
const HEADER_RULE = `// ${'-'.repeat(66)}`;

/** One generated artefact, whose body defaults to a trust-free stub. */
type GeneratedArtefact = Readonly<{
  readonly body?: string;
  readonly headerLine: string;
}>;

/**
 * A generated artefact whose header is prose copied from its TypeScript module.
 *
 * The scan skips that header, because a summary may legitimately mention a word
 * the proof body must never contain.
 */
const generatedWithHeader = ({body = GENERATED_STUB, headerLine}: GeneratedArtefact): string =>
  [HEADER_RULE, `// ${headerLine}`, HEADER_RULE, body].join('\n');

/** A fixture source file to write, whose content defaults to a comment. */
type SourceFile = Readonly<{
  readonly content?: string;
  readonly relativePath: string;
}>;

/** Writes one fixture source file, creating its directories. */
const writeSource = (fixture: Fixture, {content = '// fixture source\n', relativePath}: SourceFile) => {
  const filePath = path.join(fixture.root, relativePath);
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, content, 'utf8');
};

/** Writes the proof-source list the guards read. */
const writeList = (fixture: Fixture, lines: readonly string[]) => {
  writeFileSync(path.join(fixture.root, 'LemmaScript-files.txt'), `${lines.join('\n')}\n`, 'utf8');
};

/**
 * Runs one test inside a fixture it owns outright.
 *
 * Per-test ownership means a failing assertion cannot leave a directory behind
 * or let one test observe another's files.
 */
const inFixture = (body: (fixture: Fixture) => void): void => {
  const fixture = createFixture();
  try {
    body(fixture);
  } finally {
    rmSync(fixture.root, {force: true, recursive: true});
  }
};

/** Adds the policy source, so the guard's policy check is satisfiable. */
const addPolicySource = (fixture: Fixture): void => {
  writeSource(fixture, {relativePath: POLICY_SOURCE});
};

/** Runs the script against a policy fixture with the given list contents. */
const runWithList = (fixture: Fixture, lines: readonly string[]) => {
  addPolicySource(fixture);
  writeList(fixture, lines);
  return runProve(fixture);
};

/** The Dafny pair a proof run installs for the policy source. */
type ProofFiles = Readonly<{
  readonly dafnySource: string;
  readonly generated?: string;
}>;

/** Runs the script against a policy fixture carrying the given Dafny proofs. */
const runWithProof = (fixture: Fixture, {dafnySource, generated = GENERATED_STUB}: ProofFiles) => {
  addPolicySource(fixture);
  writeSource(fixture, {content: dafnySource, relativePath: 'app/config/keybindings-policy.dfy'});
  writeSource(fixture, {content: generated, relativePath: 'app/config/keybindings-policy.dfy.gen'});
  writeList(fixture, [POLICY_SOURCE]);
  return runProve(fixture);
};

/** Runs the script in its fixture and captures the refusal it produced. */
const runProve = (fixture: Fixture) => {
  // Git Bash translates Windows paths on entry. Build the search path
  // afterwards so stub shebangs use the same Bash instead of the WSL launcher.
  const command = 'export PATH="$PWD/fake-bin:${BASH%/*}:$PATH"; exec "$BASH" bin/prove.sh';
  const result = spawnSync('bash', ['-c', command], {
    cwd: fixture.root,
    encoding: 'utf8',
    env: withoutGitEnv(process.env)
  });
  if (result.error) throw new Error('Could not start the proof fixture', {cause: result.error});
  if (result.status !== 0 && result.status !== 1) {
    // Only the guard's own exit codes can satisfy a proof test. Preserve
    // bounded diagnostics for runner failures without dumping its environment.
    const detail = result.stderr.slice(-1024);
    throw new Error(`Proof fixture exited with status ${result.status} and signal ${result.signal}: ${detail}`);
  }
  return {status: result.status, stderr: result.stderr, stdout: result.stdout};
};

/** Allow time for Git Bash and the verifier stubs when suites run concurrently. */
const proofTest = (name: string, body: () => void): void => {
  test(name, body, 30_000);
};

proofTest('the proof fixture resolves its own tool before the runner tools', () => {
  inFixture((fixture) => {
    const folder = path.join(fixture.root, 'fake-bin');
    const tool = path.join(folder, 'fixture-check');
    writeStub({filePath: tool, body: '#!/usr/bin/env bash\nprintf "fixture-tool"\n'});
    writeSource(fixture, {relativePath: 'bin/prove.sh', content: 'fixture-check\n'});
    const result = runProve(fixture);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('fixture-tool');
  });
});

proofTest('an abnormal runner exit keeps its status and child diagnostic', () => {
  inFixture((fixture) => {
    writeSource(fixture, {relativePath: 'bin/prove.sh', content: 'echo fixture-error >&2\nexit 111\n'});
    expect(() => runProve(fixture)).toThrow(/status 111.*fixture-error/);
  });
});

proofTest('prove refuses a missing proof-source list', () => {
  inFixture((fixture) => {
    const result = runProve(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Missing LemmaScript-files.txt.');
  });
});

proofTest('prove refuses a list with no proof sources', () => {
  inFixture((fixture) => {
    const result = runWithList(fixture, ['# only a comment']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('lists no proof sources');
  });
});

proofTest('prove refuses a listed source that does not exist', () => {
  inFixture((fixture) => {
    const result = runWithList(fixture, ['app/config/absent.ts']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Listed proof source 'app/config/absent.ts' does not exist.");
  });
});

proofTest('prove refuses a non-integer timeout', () => {
  inFixture((fixture) => {
    const result = runWithList(fixture, [`${POLICY_SOURCE} soon`]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Timeout 'soon' for '${POLICY_SOURCE}' is not an integer.`);
  });
});

proofTest('prove refuses a timeout long enough for lsc to downgrade the check', () => {
  inFixture((fixture) => {
    const result = runWithList(fixture, [`${POLICY_SOURCE} 61`]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('exceeds the 60s limit');
  });
});

proofTest('prove refuses text after the timeout column', () => {
  // The list has two columns; a third word would otherwise be silently ignored.
  inFixture((fixture) => {
    const result = runWithList(fixture, [`${POLICY_SOURCE} 10 typo`]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Unexpected text 'typo' after the timeout for '${POLICY_SOURCE}'.`);
  });
});

proofTest('prove refuses to skip the policy proof when the policy exists unlisted', () => {
  inFixture((fixture) => {
    writeSource(fixture, {relativePath: POLICY_SOURCE});
    writeSource(fixture, {relativePath: 'app/config/other.ts'});
    writeList(fixture, ['app/config/other.ts']);

    const result = runProve(fixture);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${POLICY_SOURCE} exists but is not listed`);
  });
});

proofTest('prove refuses a forbidden Dafny trust construct', () => {
  inFixture((fixture) => {
    const result = runWithProof(fixture, {dafnySource: 'lemma Bad()\n  ensures false\n{\n  assume false;\n}\n'});

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Forbidden Dafny trust construct found');
  });
});

proofTest('prove refuses a spaced axiom attribute that is not the admitted one', () => {
  // Dafny accepts whitespace inside an attribute, so `{: axiom }` must not slip
  // past the comparison against the one admitted line.
  inFixture((fixture) => {
    const result = runWithProof(fixture, {dafnySource: 'function {: axiom } emptyUserKeymaps(): UserKeymaps\n'});

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Forbidden Dafny trust construct found');
  });
});

proofTest('prove refuses a spaced verify-false attribute', () => {
  inFixture((fixture) => {
    const result = runWithProof(fixture, {dafnySource: 'lemma Bad()\n  ensures true\n  {: verify false }\n{\n}\n'});

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Forbidden Dafny trust construct found');
  });
});

proofTest('prove refuses a trust construct in a generated artefact body', () => {
  inFixture((fixture) => {
    const result = runWithProof(fixture, {
      dafnySource: '// hand-authored proof\n',
      generated: generatedWithHeader({body: 'lemma Bad()\n{\n  assume false;\n}\n', headerLine: 'Generated proof.'})
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Forbidden Dafny trust construct found');
  });
});

proofTest('prove ignores a trust word in a generated artefact header', () => {
  // The header is copied from the TypeScript module's prose summary, so a word
  // the scan forbids there is a description, not a proof step. The word is the
  // standalone lowercase form the pattern matches: "Assumes" would slip past
  // the scan even without the header skip, and the test would prove nothing.
  inFixture((fixture) => {
    const result = runWithProof(fixture, {
      dafnySource: '// hand-authored proof\n',
      generated: generatedWithHeader({headerLine: 'We assume nothing here.'})
    });

    expect(result.status).toBe(0);
  });
});

proofTest('prove ignores a hand-authored proof outside the policy directory', () => {
  // The list is authoritative, so a proof listed from elsewhere is still
  // scanned; this pins that the scan follows the list rather than a fixed path.
  inFixture((fixture) => {
    writeSource(fixture, {relativePath: POLICY_SOURCE});
    writeSource(fixture, {content: GENERATED_STUB, relativePath: 'app/config/keybindings-policy.dfy.gen'});
    writeSource(fixture, {relativePath: 'test/proofs/other.ts'});
    writeSource(fixture, {content: 'lemma Other()\n{\n  assume false;\n}\n', relativePath: 'test/proofs/other.dfy'});
    writeSource(fixture, {content: GENERATED_STUB, relativePath: 'test/proofs/other.dfy.gen'});
    writeList(fixture, [POLICY_SOURCE, 'test/proofs/other.ts']);

    const result = runProve(fixture);

    expect(result.status).toBe(1);
    // The refusal prints the offending line, which only this proof contains.
    expect(result.stderr).toContain('assume false;');
  });
});

proofTest('prove refuses a verifier summary that verified nothing', () => {
  inFixture((fixture) => {
    writeStub({
      body: '#!/usr/bin/env bash\necho "Dafny program verifier finished with 0 verified, 0 errors"\n',
      filePath: path.join(fixture.root, 'node_modules', '.bin', 'lsc')
    });

    const result = runWithProof(fixture, {dafnySource: '// hand-authored proof\n'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('zero verified programs');
  });
});

proofTest('prove refuses an early vacuous summary followed by a positive one', () => {
  // Checking only the last count would pass this run: one source verified
  // nothing, while a later summary supplies the positive total.
  inFixture((fixture) => {
    writeStub({
      body:
        '#!/usr/bin/env bash\n' +
        'echo "Dafny program verifier finished with 0 verified, 0 errors"\n' +
        'echo "Dafny program verifier finished with 3 verified, 0 errors"\n',
      filePath: path.join(fixture.root, 'node_modules', '.bin', 'lsc')
    });

    const result = runWithProof(fixture, {dafnySource: '// hand-authored proof\n'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('zero verified programs');
  });
});

// Regeneration runs after the initial file checks. A disappearing input must
// stop the trust scan even if the generator itself reported success.
for (const [removed, diagnostic] of [
  ['LemmaScript-files.txt', 'Could not list proof artefacts for the trust scan.'],
  ['app/config/keybindings-policy.dfy.gen', 'No proof artefacts were available for the trust scan.']
] as const) {
  proofTest(`prove refuses when regeneration removes ${removed}`, () =>
    inFixture((fixture) => {
      writeSource(fixture, {
        relativePath: 'bin/generate-dafny.mjs',
        content: `import {unlinkSync} from 'node:fs'; unlinkSync('${removed}');`
      });
      writeSource(fixture, {relativePath: 'app/config/keybindings-policy.dfy.gen', content: GENERATED_STUB});
      const result = runWithList(fixture, [POLICY_SOURCE]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(diagnostic);
    })
  );
}

proofTest('prove refuses a failed generated proof scan', () =>
  inFixture((fixture) => {
    writeStub({body: '#!/usr/bin/env bash\nexit 2\n', filePath: path.join(fixture.root, 'fake-bin', 'awk')});
    const result = runWithProof(fixture, {dafnySource: '// safe proof\n'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not scan trust constructs in 'app/config/keybindings-policy.dfy.gen'.");
  })
);

proofTest('prove refuses when the trust scanner itself fails', () =>
  inFixture((fixture) => {
    const body = '#!/usr/bin/env bash\nif [[ "$1" == "-HnE" ]]; then exit 2; fi\nexec /usr/bin/grep "$@"\n';
    writeStub({body, filePath: path.join(fixture.root, 'fake-bin', 'grep')});
    const result = runWithProof(fixture, {dafnySource: 'function {:axiom} OtherAxiom(): int\n'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Could not scan trust constructs');
  })
);

for (const line of admittedAxioms) {
  proofTest(`prove admits and verifies ${line}`, () =>
    inFixture((fixture) => {
      const result = runWithProof(fixture, {dafnySource: `${line}\n`});
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Dafny program verifier finished with 1 verified, 0 errors');
    })
  );
}

proofTest('prove rejects every trust line except the two exact declarations', () =>
  inFixture((fixture) => {
    // Batch diagnostics so Git Bash runs at most three times, even on failure.
    fc.assert(
      fc.property(axiomBatch, (lines) => {
        const rejected = lines.filter((line) => !admittedAxioms.includes(line));
        const result = runWithProof(fixture, {dafnySource: `${lines.join('\n')}\n`});
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('Forbidden Dafny trust construct found');
        expect(result.stderr.split(/\r?\n/).slice(0, rejected.length)).toEqual(rejected);
      }),
      {numRuns: Math.min(fastCheckRunCount(), 3), endOnFailure: true}
    );
  })
);
