/**
 * The workflow's six stages, and how to say them.
 *
 * The wording lives in the message catalogues rather than in the database,
 * because a stage name is app vocabulary and not something anyone types: the
 * update endpoint accepts only the description. The row carries a
 * stable key instead, which is what the translation hangs on and what crosses
 * the API — the server has no locale, so it must never be the thing that picks
 * the words.
 */
export const STAGE_KEYS = ["RECEIVED", "WET_PREP", "DRY_PREP", "ANALYSIS", "REPORT", "FINAL_REPORT"] as const;

export type StageKey = (typeof STAGE_KEYS)[number];

/**
 * The furthest a preparator moves a sample, from the app. ANALISA follows on
 * its own once the analyst saves its results (stage-auto.ts).
 */
export const PREPARATOR_LAST_STAGE: StageKey = "DRY_PREP";

/** Where the analyst sends a sample: from there on its results are final (report-lock.ts). */
export const REPORT_STAGE_KEY: StageKey = "REPORT";

/**
 * The last stage: the Database team's mark that a sample is done with. All its
 * data is locked there (report-lock.ts) until the lab admin corrects its stage.
 */
export const FINAL_REPORT_STAGE_KEY: StageKey = "FINAL_REPORT";

/** The stages where a sample's results can no longer be changed. */
export const RESULTS_LOCKED_STAGE_KEYS: readonly StageKey[] = [REPORT_STAGE_KEY, FINAL_REPORT_STAGE_KEY];

/** Whether a sample on this stage has its results locked (REPORT and on). */
export function isResultsLocked(key: string | null | undefined): boolean {
  return (RESULTS_LOCKED_STAGE_KEYS as readonly (string | null | undefined)[]).includes(key);
}

/** Whether a sample on this stage has all its data locked (FINAL REPORT). */
export function isFinalized(key: string | null | undefined): boolean {
  return key === FINAL_REPORT_STAGE_KEY;
}

function isStageKey(value: string | null | undefined): value is StageKey {
  return typeof value === "string" && (STAGE_KEYS as readonly string[]).includes(value);
}

/**
 * What to call a stage on screen.
 *
 * Falls back to the name stored on the row, for a stage added later that has
 * no key yet. Checked against the known list rather than handed to `t`
 * directly: an unrecognised key would otherwise throw and take the whole
 * screen with it, and a stage nobody has translated is worth showing under its
 * stored name, not worth a blank page.
 */
export function stageLabel(
  t: (key: StageKey) => string,
  key: string | null | undefined,
  fallbackName: string
): string {
  return isStageKey(key) ? t(key) : fallbackName;
}
