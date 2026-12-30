/** @file Order Monday RPM builds below the forthcoming stable version used by plan.ts. */
/** Example: weeklyRpmVersion('4.0.0-canary.5', 'weekly-2026-12-21') returns '4.0.0~weekly.20261221'. */
export function weeklyRpmVersion(baseVersion: string, weeklyTag: string): string {
  const base = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(.+))?$/.exec(baseVersion);
  if (!base) throw new Error('Invalid RPM base version');
  const suffix = base.at(4);
  if (suffix !== undefined && !isValidPrerelease(suffix)) throw new Error('Invalid RPM base version suffix');

  const date = weeklyMonday(weeklyTag);
  return `${base[1]}.${base[2]}.${base[3]}~weekly.${date.replaceAll('-', '')}`;
}

function weeklyMonday(weeklyTag: string) {
  const match = /^weekly-(\d{4})-(\d{2})-(\d{2})$/.exec(weeklyTag);
  if (!match) throw new Error('Invalid weekly tag');
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  requireMonday(date);
  return date;
}

function requireMonday(date: string) {
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid weekly date');
  }
  if (parsedDate.getUTCFullYear() === 0) throw new Error('Invalid weekly date');
  if (parsedDate.getUTCDay() !== 1) throw new Error('Expected a Monday');
}

function isValidPrerelease(value: string): boolean {
  return value.split('.').every((identifier) => {
    if (!/^[0-9A-Za-z-]+$/.test(identifier)) return false;
    return !/^\d+$/.test(identifier) || identifier === '0' || !identifier.startsWith('0');
  });
}
