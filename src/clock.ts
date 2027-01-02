// The date the dated records are read against: an accepted risk's end date, an
// exception's expiry. It is always the machine's date when the tool runs. No flag and
// no environment variable moves it, so nobody can run the tool "in the past" to keep an
// expired record alive; the tests fix it through this module, which the command line
// never reaches.
let fixed: string | null = null;

/** Today as YYYY-MM-DD. */
export const today = (): string => {
  if (fixed) return fixed;
  const d = new Date(); // the machine's local calendar day, not UTC's
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** For tests only: fix the date, or pass null to return to the machine's date. */
export function setTodayForTests(date: string | null): void {
  fixed = date;
}
