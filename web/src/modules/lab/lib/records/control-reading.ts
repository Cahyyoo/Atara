/**
 * Control readings: a reference sample ("O184", "O187", "OREAS"...) or a
 * blank put through the XRF to see that it still reads true.
 *
 * Nobody makes a barcode for one, so a pasted row of it names no sample. It is
 * kept all the same, as a lab record of its own with `controlIdent` set and no
 * sample, lab code or Sample ID -- which is also what keeps it out of every
 * figure about the mine: those all read records through their sample.
 *
 * One reading is one record: the same reference measured twice is two.
 */

/**
 * Letters then digits and nothing between them. A real Sample ID is made of
 * parts with a space or a slash between, so one mistyped is never read as a
 * reference sample.
 */
const CONTROL_IDENT = /^[A-Z]{1,8}-?\d{1,5}[A-Z]?$/;

/**
 * The controls the sheet names by a word alone, with no number. Listed one by
 * one rather than let any word through: a word on its own may be a place code
 * mistyped ("LAM"), and that must stay unknown. No master code is either.
 */
const NAMED_CONTROLS = new Set(["OREAS", "BLANK"]);

/** The reference sample a pasted Sample ID names, or null when it cannot be one. */
export function controlIdentOf(key: string): string | null {
  const ident = key.trim().toUpperCase();
  return CONTROL_IDENT.test(ident) || NAMED_CONTROLS.has(ident) ? ident : null;
}
