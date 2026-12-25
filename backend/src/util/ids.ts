import { customAlphabet } from "nanoid";

const nano = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 12);

export function newId(prefix: string): string {
  return `${prefix}_${nano()}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function monthKeyOf(isoDate: string): string {
  return isoDate.slice(0, 7); // YYYY-MM
}

export function currentMonthKey(): string {
  return monthKeyOf(nowIso());
}
