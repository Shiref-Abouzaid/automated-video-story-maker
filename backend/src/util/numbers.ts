/**
 * Converts a non-negative integer into Egyptian colloquial Arabic number words
 * (e.g. 1943 -> "ألف وتسعمية وتلاتة وأربعين"), for spelling out spoken dates/counts in
 * narration. Not for technical numbers (scene timing, video duration), which stay digits.
 */

const ONES = ["", "واحد", "اتنين", "تلاتة", "أربعة", "خمسة", "ستة", "سبعة", "تمنية", "تسعة"];
const TEENS = ["عشرة", "احداشر", "اتناشر", "تلاتاشر", "أربعتاشر", "خمستاشر", "ستاشر", "سبعتاشر", "تمنتاشر", "تسعتاشر"];
const TENS: Record<number, string> = {
  20: "عشرين",
  30: "تلاتين",
  40: "أربعين",
  50: "خمسين",
  60: "ستين",
  70: "سبعين",
  80: "تمانين",
  90: "تسعين",
};
const HUNDREDS: Record<number, string> = {
  100: "مية",
  200: "ميتين",
  300: "تلاتمية",
  400: "أربعمية",
  500: "خمسمية",
  600: "ستمية",
  700: "سبعمية",
  800: "تمنمية",
  900: "تسعمية",
};
const THOUSANDS_UNIT = ["", "", "", "تلات", "أربع", "خمس", "ست", "سبع", "تمن", "تسع"]; // construct form before "آلاف"

function twoDigits(n: number): string {
  if (n === 0) return "";
  if (n < 10) return ONES[n]!;
  if (n < 20) return TEENS[n - 10]!;
  const tens = Math.floor(n / 10) * 10;
  const ones = n % 10;
  return ones === 0 ? TENS[tens]! : `${ONES[ones]} و${TENS[tens]}`;
}

function threeDigits(n: number): string {
  const hundreds = Math.floor(n / 100) * 100;
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds > 0) parts.push(HUNDREDS[hundreds]!);
  if (rest > 0) parts.push(twoDigits(rest));
  return parts.join(" و");
}

export function numberToEgyptianArabicWords(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`numberToEgyptianArabicWords only supports non-negative integers, got ${value}`);
  }
  if (value === 0) return "صفر";
  const thousands = Math.floor(value / 1000);
  const rest = value % 1000;
  const parts: string[] = [];
  if (thousands === 1) parts.push("ألف");
  else if (thousands === 2) parts.push("ألفين");
  else if (thousands > 0 && thousands < 10) parts.push(`${THOUSANDS_UNIT[thousands]} آلاف`);
  else if (thousands >= 10) parts.push(`${twoDigits(thousands)} ألف`); // uncommon for this app's content, kept for completeness
  if (rest > 0) parts.push(threeDigits(rest));
  return parts.join(" و");
}

/** Matches runs of Western or Arabic-Indic digits — a sign a number wasn't spelled out. */
const RAW_DIGIT_RUN = /[0-9\u0660-\u0669]+/g;

export function findRawDigitRuns(text: string): string[] {
  return [...text.matchAll(RAW_DIGIT_RUN)].map((m) => m[0]);
}
