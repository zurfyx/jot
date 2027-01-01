/**
 * The year of the build, for the landing footer's copyright line: a constant in
 * the client and in the prerendered page (D31), so React hydrates the same year
 * however long after the build the page is opened. JOT_BUILD_YEAR sets another:
 * the screenshots' baselines hold one year (playwright.config.ts).
 */
const year = process.env.JOT_BUILD_YEAR ?? String(new Date().getFullYear());

export const buildYear = { __BUILD_YEAR__: JSON.stringify(year) };
