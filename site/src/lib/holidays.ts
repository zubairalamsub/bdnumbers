// The public holiday list the site shows: the government's own list for a year that has one
// (OFFICIAL_HOLIDAYS), Google's calendar (from the worker, in latest.json) for any other year.
import { HOLIDAY_NAMES_BN, OFFICIAL_HOLIDAYS, type Holiday, type LatestResponse, type OfficialHoliday } from '@bdnumbers/shared';

export interface ListedHoliday extends Holiday {
  /** General holiday or by executive order; known only for a year with an official list. */
  kind?: OfficialHoliday['kind'];
  /** Depends on the moon: from the official list, or Google's "(tentative)". */
  moon?: boolean;
}

const TENTATIVE = /\s*\(tentative\)\s*$/i;

/** Every public holiday, by date. */
export function publicHolidays(google: readonly Holiday[]): ListedHoliday[] {
  const fromGoogle = google
    .filter((h) => h.type === 'public' && !OFFICIAL_HOLIDAYS[h.date.slice(0, 4)])
    .map((h): ListedHoliday => {
      // Google marks a holiday it is unsure of "Eid ul-Fitr (tentative)", which the Bengali names don't know.
      const name = h.name.replace(TENTATIVE, '');
      return { ...h, name, name_bn: h.name_bn ?? HOLIDAY_NAMES_BN[name] ?? null, ...(TENTATIVE.test(h.name) ? { moon: true } : {}) };
    });
  const official = Object.values(OFFICIAL_HOLIDAYS).flatMap((list) => list.holidays);
  return [...fromGoogle, ...official].sort((a, b) => a.date.localeCompare(b.date));
}

export const holidaysFrom = (latest: LatestResponse) =>
  publicHolidays((latest.series.find((e) => e.key === 'holidays_public')?.meta?.holidays as Holiday[] | undefined) ?? []);

/**
 * The year the page is about: next year from 1 December once there is a list for it, when people start
 * looking for it, otherwise this year.
 */
export function listYear(today: string, holidays: readonly ListedHoliday[]): string {
  const year = Number(today.slice(0, 4));
  const next = String(year + 1);
  return today.slice(5, 7) === '12' && holidays.some((h) => h.date.startsWith(next)) ? next : String(year);
}

/** Friday or Saturday, the weekly days off. */
export const onWeekend = (date: string) => [5, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
