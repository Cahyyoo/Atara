import type { Persona } from "@/core/lib/auth/permissions";

/**
 * Who may do what in the Lab module (sample monitoring), by persona.
 *
 * Merged with every other module's table in src/modules/capabilities.ts;
 * permissions.ts (`can`) is the only thing that reads the result.
 */

/** The lab's people: everybody who works in the sample-monitoring module. */
export const LAB_PERSONAS = ["LAB_ADMIN", "DATABASE", "ANALISIS", "PREPARATOR"] as const;
export type LabPersona = (typeof LAB_PERSONAS)[number];

export function isLabPersona(persona: Persona | null): persona is LabPersona {
  return persona !== null && (LAB_PERSONAS as readonly string[]).includes(persona);
}

const LAB = LAB_PERSONAS;

export const LAB_CAPABILITIES = {
  /** The lab dashboard's figures and charts. */
  viewDashboard: LAB,
  /** The wall monitor (TV mode): the lab admin puts it up for everyone to see. */
  viewTvMode: ["LAB_ADMIN"],
  /** The dashboard's stage SLA settings and its samples export. */
  manageDashboard: ["LAB_ADMIN"],

  /** The Sample Database page. */
  viewDatabase: ["LAB_ADMIN", "DATABASE"],
  /** Its export, the deleted-records view, and a record's change history. */
  exportDatabase: ["LAB_ADMIN", "DATABASE"],
  viewDeletedRecords: ["LAB_ADMIN", "DATABASE"],
  viewRecordHistory: ["LAB_ADMIN", "DATABASE", "ANALISIS"],
  /**
   * Working blind: results are entered against the Lab Code alone, so where a
   * sample came from cannot colour them. Not a right but a rule -- every screen
   * of whoever holds it goes without the Sample ID and its parts, and matches
   * by Lab Code (ident-hidden.ts).
   */
  workWithoutSampleIdent: ["ANALISIS"],
  /** Editing a record, and removing or restoring samples. Admin reads only. */
  editDatabase: ["DATABASE"],
  /**
   * Filling in or correcting a sample's identity, and so its Sample ID, and
   * nothing else on the record. The preparator does it from the mobile app
   * with the bag in hand, where the parts are read off the label.
   */
  editSampleIdentity: ["DATABASE", "PREPARATOR"],
  /**
   * The moisture-content weighing (Wp, W0, Wd), from the mobile app. The
   * preparator's alone: the Database role reads it and no longer changes it.
   */
  editMoisture: ["PREPARATOR"],

  /** Generate Barcode and Reprint Labels, and the print button on a sample. */
  generateSamples: ["DATABASE"],
  printLabels: ["DATABASE"],

  /** Enter Results: the grid, the paste and the workbook import. */
  enterResults: ["ANALISIS"],
  /** Lab records as data, for every page that lists them. */
  readLabRecords: ["LAB_ADMIN", "DATABASE", "ANALISIS"],

  /** Who moved which sample, and when. */
  viewActivity: ["LAB_ADMIN"],
  manageMasterData: ["LAB_ADMIN"],
  /** The lab's own switches: whether the mobile app shows Sample IDs, for one. */
  manageLabSettings: ["LAB_ADMIN"],
  /** Sending lab records to Odoo: its status, a connection test, and sending everything again. */
  manageOdooSync: ["LAB_ADMIN"],
  /**
   * Adding a code to a master list straight from a picker, the way the
   * identity forms offer it. Adding only: renaming, retiring and removing a
   * code stay with manageMasterData.
   */
  addMasterOption: ["LAB_ADMIN", "DATABASE", "PREPARATOR"],

  /** Scanning a sample into its next stage, from the mobile app. */
  scanSamples: ["PREPARATOR"],
  /** Moving a sample back, or past a stage, with a stated reason. */
  overrideStage: ["PREPARATOR"],
  /**
   * The same correction from a sample's page on the website, for when the
   * phone in the lab was the thing that got it wrong.
   */
  correctStage: ["LAB_ADMIN"],
  /** Moving samples on from ANALISA to REPORT, once their results are done. */
  reportSamples: ["ANALISIS"],
  /** Moving samples on from REPORT to FINAL REPORT, once they are done with for good. */
  finalizeSamples: ["DATABASE"],
} as const satisfies Record<string, readonly Persona[]>;
