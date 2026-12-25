import { OFFICIAL_HOLIDAYS, type Holiday } from '@bdnumbers/shared';
import { describe, expect, it } from 'vitest';
import { listYear, onWeekend, publicHolidays } from './holidays';

const google = (date: string, name: string, name_bn: string | null = null, type: Holiday['type'] = 'public'): Holiday => ({ date, name, name_bn, type });

describe('public holidays', () => {
  const list = publicHolidays([
    google('2026-12-16', 'Victory Day', 'বিজয় দিবস'),
    google('2026-12-24', 'Christmas Eve', null, 'observance'),
    // Google's 2027 entries give way to the government's list.
    google('2027-03-10', 'Eid ul-Fitr (tentative)'),
    google('2028-02-21', "Language Martyrs' Day", 'শহীদ দিবস ও আন্তর্জাতিক মাতৃভাষা দিবস'),
    google('2028-02-27', 'Eid ul-Fitr (tentative)'),
  ]);

  it("uses the government's list for 2027 and Google's for other years, public holidays only", () => {
    const y2027 = list.filter((h) => h.date.startsWith('2027'));
    expect(y2027).toEqual(OFFICIAL_HOLIDAYS['2027']!.holidays);
    expect(list.filter((h) => !h.date.startsWith('2027')).map((h) => h.date)).toEqual(['2026-12-16', '2028-02-21', '2028-02-27']);
  });

  it('names a tentative Google holiday in Bengali and marks it as depending on the moon', () => {
    expect(list.at(-1)).toMatchObject({ name: 'Eid ul-Fitr', name_bn: 'ঈদুল ফিতর', moon: true });
  });

  it('has the 2027 counts the gazette gives: 29 holidays, 15 general, 14 by executive order, 7 on weekends', () => {
    const y = OFFICIAL_HOLIDAYS['2027']!.holidays;
    expect(y).toHaveLength(29);
    expect(y.filter((h) => h.kind === 'general')).toHaveLength(15);
    expect(y.filter((h) => h.kind === 'executive')).toHaveLength(14);
    expect(y.filter((h) => onWeekend(h.date))).toHaveLength(7);
    expect(y.every((h) => h.name_bn)).toBe(true);
  });

  it('is about next year from 1 December, once there is a list for it', () => {
    expect(listYear('2026-11-30', list)).toBe('2026');
    expect(listYear('2026-12-01', list)).toBe('2027');
    expect(listYear('2027-06-01', list)).toBe('2027');
    expect(listYear('2028-12-05', list)).toBe('2028');
  });
});
