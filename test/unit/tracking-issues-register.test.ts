/** @file Keep each hardening exception linked to an owner and review trigger. */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
const register = readFileSync(new URL('../../docs/tracking-issues.md', import.meta.url), 'utf8');
const entries = register.split(/^## /m);
for (const [id, issue] of Object.entries({
  'CSP-001': 436,
  'CSP-002': 437,
  'XTERM-001': 438,
  'CSSCOMPAT-001': 290,
  'CSSCOMPAT-002': 291,
  'PLUGINCOMPAT-001': 439
})) {
  test(id + ' identifies an accountable review', () => {
    const entry = entries.find((section) => section.startsWith(id + ' ')) ?? '';
    expect(entry).toContain('/issues/' + issue);
    expect(entry).toMatch(/^(?:- )?Status: Open$/m);
    expect(entry).toContain('Owner: @leynos');
    expect(entry).toMatch(/Mitigation: \S/);
    expect(entry).toMatch(/Review by: (?:2027-03-26|26 March 2027) or .+/);
  });
}
