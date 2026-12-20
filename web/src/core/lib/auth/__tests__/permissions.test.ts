import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guard } from "@/core/testing/guards";
import { MODULES } from "@/modules/registry";
import {
  CAPABILITIES,
  DEPARTMENTS,
  PERSONAS,
  ROLES,
  can,
  isDepartment,
  isRole,
  isValidAccess,
  personaOf,
  type Access,
  type Capability,
  type Persona,
} from "@/core/lib/auth/permissions";

/**
 * The role table as it was agreed, written out in full.
 *
 * Every page, route and menu item asks permissions.ts, so a slip here opens
 * or closes a door everywhere at once. Pinned by hand rather than derived, so
 * that changing who may do what has to be done twice -- once in the table and
 * once here -- and cannot happen by accident.
 */
const AGREED: Record<Persona, Capability[]> = {
  SUPER_ADMIN: ["manageUsers", "manageAnnouncements", "viewSignInAudit", "exportBackup", "manageMobileServer"],
  LAB_ADMIN: [
    "viewDashboard",
    "manageDashboard",
    "viewDatabase",
    "exportDatabase",
    "viewDeletedRecords",
    "viewRecordHistory",
    "readLabRecords",
    "viewActivity",
    "manageUsers",
    "manageMasterData",
    "manageLabSettings",
    "manageOdooSync",
    "addMasterOption",
    "correctStage",
    "viewTvMode",
  ],
  DATABASE: [
    "viewDashboard",
    "viewDatabase",
    "exportDatabase",
    "viewDeletedRecords",
    "viewRecordHistory",
    "editDatabase",
    "editSampleIdentity",
    "generateSamples",
    "printLabels",
    "readLabRecords",
    "addMasterOption",
    "finalizeSamples",
  ],
  ANALISIS: [
    "viewDashboard",
    "viewRecordHistory",
    "enterResults",
    "readLabRecords",
    "reportSamples",
    "workWithoutSampleIdent",
  ],
  PREPARATOR: ["viewDashboard", "scanSamples", "overrideStage", "editSampleIdentity", "addMasterOption", "editMoisture"],
  EKSPLORASI_ADMIN: ["manageExplorationData"],
};

/** One account per persona, as role and department. */
const ACCOUNTS: Record<Persona, Access> = {
  SUPER_ADMIN: { role: "SUPER_ADMIN", department: null },
  LAB_ADMIN: { role: "ADMIN", department: "LAB" },
  DATABASE: { role: "DATABASE", department: "LAB" },
  ANALISIS: { role: "ANALISIS", department: "LAB" },
  PREPARATOR: { role: "PREPARATOR", department: "LAB" },
  EKSPLORASI_ADMIN: { role: "ADMIN", department: "EKSPLORASI" },
};

const ALL_CAPABILITIES = Object.keys(CAPABILITIES) as Capability[];

describe("the role table", () => {
  for (const persona of PERSONAS) {
    it(`gives ${persona} exactly what was agreed`, () => {
      const held = ALL_CAPABILITIES.filter((cap) => can(ACCOUNTS[persona], cap));
      expect(held.sort()).toEqual([...AGREED[persona]].sort());
    });
  }

  it("keeps the sample database read-only for the lab admin", () => {
    expect(can(ACCOUNTS.LAB_ADMIN, "viewDatabase")).toBe(true);
    expect(can(ACCOUNTS.LAB_ADMIN, "editDatabase")).toBe(false);
  });

  it("leaves scanning, and correcting a scan, to the preparator alone", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "scanSamples"), persona).toBe(persona === "PREPARATOR");
      expect(can(ACCOUNTS[persona], "overrideStage"), persona).toBe(persona === "PREPARATOR");
    }
  });

  it("keeps each department out of the other's module", () => {
    const lab: Capability[] = ["viewDashboard", "viewDatabase", "readLabRecords", "manageMasterData"];
    for (const cap of lab) expect(can(ACCOUNTS.EKSPLORASI_ADMIN, cap), cap).toBe(false);
    for (const persona of ["LAB_ADMIN", "DATABASE", "ANALISIS", "PREPARATOR"] as const) {
      expect(can(ACCOUNTS[persona], "manageExplorationData"), persona).toBe(false);
    }
  });

  it("keeps the super admin out of the modules' work", () => {
    for (const cap of ["viewDashboard", "viewDatabase", "manageExplorationData", "manageMasterData"] as const) {
      expect(can(ACCOUNTS.SUPER_ADMIN, cap), cap).toBe(false);
    }
  });

  it("recognises only the known roles and departments", () => {
    for (const role of ROLES) expect(isRole(role)).toBe(true);
    for (const other of ["admin", "USER", "LAB_ADMIN", "", null, undefined, 1]) expect(isRole(other)).toBe(false);
    for (const department of DEPARTMENTS) expect(isDepartment(department)).toBe(true);
    for (const other of ["lab", "GEOLOGY", "", null]) expect(isDepartment(other)).toBe(false);
  });
});

describe("roles within departments", () => {
  it("names each valid pair as one persona", () => {
    for (const persona of PERSONAS) expect(personaOf(ACCOUNTS[persona])).toBe(persona);
  });

  it("refuses the pairs that may not exist, and grants them nothing", () => {
    const invalid: Access[] = [
      { role: "SUPER_ADMIN", department: "LAB" },
      { role: "ADMIN", department: null },
      { role: "PREPARATOR", department: "EKSPLORASI" },
      { role: "DATABASE", department: null },
    ];
    for (const access of invalid) {
      expect(isValidAccess(access.role, access.department), JSON.stringify(access)).toBe(false);
      expect(personaOf(access)).toBeNull();
      expect(ALL_CAPABILITIES.some((cap) => can(access, cap))).toBe(false);
    }
  });
});

describe("where the table is enforced", () => {
  const read = (...parts: string[]) =>
    readFileSync(join(process.cwd(), "src", ...parts), "utf8");

  it("has no role name compared by hand outside permissions.ts", () => {
    // The shape that used to be everywhere. A new one would be a rule the
    // table does not know about.
    const files = [
      ["core", "lib", "http", "api-auth.ts"],
      ["core", "lib", "http", "page-auth.ts"],
      ["modules", "lab", "lib", "stages", "stage-transition.ts"],
      ["core", "components", "layout", "module-nav.tsx"],
      ["app", "api", "(lab)", "lab-records", "route.ts"],
      ["app", "api", "(system)", "users", "[id]", "route.ts"],
      ["app", "(app)", "lab", "dashboard", "page.tsx"],
      ["app", "(app)", "lab", "database", "page.tsx"],
      ["app", "(app)", "lab", "samples", "[code]", "page.tsx"],
    ];
    for (const parts of files) {
      expect(read(...parts), parts.join("/")).not.toMatch(/role\s*[!=]==\s*"(SUPER_ADMIN|ADMIN|PREPARATOR)"/);
    }
  });

  it("guards each page with the capability its menu item needs", () => {
    const pages: [string[], Capability][] = [
      [["app", "(app)", "users", "page.tsx"], "manageUsers"],
      [["app", "(app)", "lab", "master-data", "page.tsx"], "manageMasterData"],
      [["app", "(app)", "lab", "activity", "page.tsx"], "viewActivity"],
      [["app", "(app)", "lab", "settings", "page.tsx"], "manageLabSettings"],
      [["app", "(app)", "lab", "assay", "page.tsx"], "enterResults"],
      [["app", "(app)", "lab", "database", "page.tsx"], "viewDatabase"],
      [["app", "(app)", "lab", "samples", "generate", "layout.tsx"], "generateSamples"],
      [["app", "(app)", "lab", "samples", "labels", "layout.tsx"], "printLabels"],
      [["app", "(app)", "lab", "grade", "page.tsx"], "readLabRecords"],
      [["app", "(app)", "lab", "dashboard", "page.tsx"], "viewDashboard"],
      [["app", "(app)", "eksplorasi", "dashboard", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "data-source", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "data-source", "new", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "data-source", "[id]", "edit", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "standard", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "standard", "new", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "standard", "[id]", "edit", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "blank", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "blank", "new", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "blank", "[id]", "edit", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "duplicate", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "duplicate", "new", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "eksplorasi", "duplicate", "[id]", "edit", "page.tsx"], "manageExplorationData"],
      [["app", "(app)", "admin", "page.tsx"], "manageAnnouncements"],
      [["app", "(app)", "admin", "sign-ins", "page.tsx"], "viewSignInAudit"],
    ];
    // The menu is every module's manifest (src/modules/registry.ts).
    const navCapabilities = MODULES.flatMap((m) => m.nav.map((item) => item.capability as string));
    for (const [parts, capability] of pages) {
      expect(read(...parts), parts.join("/")).toContain(`requireCapabilityPage("${capability}")`);
      expect(navCapabilities).toContain(capability);
    }
  });

  it("guards each module as a whole as well as page by page", () => {
    expect(read("app", "(app)", "lab", "layout.tsx")).toContain('requireCapabilityPage("viewDashboard")');
    expect(read("app", "(app)", "eksplorasi", "layout.tsx")).toContain(
      'requireCapabilityPage("manageExplorationData")'
    );
  });

  it("lets only the lab admin correct a stage from the website", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "correctStage"), persona).toBe(persona === "LAB_ADMIN");
    }
    expect(read("app", "api", "(lab)", "samples", "[code]", "stage", "route.ts")).toMatch(guard("correctStage"));
  });

  it("puts the TV mode, page and figures, in the lab admin's hands alone", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "viewTvMode"), persona).toBe(persona === "LAB_ADMIN");
    }
    expect(read("app", "(tv)", "lab", "tv", "page.tsx")).toContain('requireCapabilityPage("viewTvMode")');
    expect(read("app", "api", "(lab)", "samples", "ytd", "route.ts")).toMatch(guard("viewTvMode"));
  });

  it("lets only the analyst move samples on to REPORT", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "reportSamples"), persona).toBe(persona === "ANALISIS");
    }
    expect(read("app", "api", "(lab)", "samples", "report", "route.ts")).toMatch(guard("reportSamples"));
  });

  it("lets only the Database role move samples on to FINAL REPORT", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "finalizeSamples"), persona).toBe(persona === "DATABASE");
    }
    expect(read("app", "api", "(lab)", "samples", "final-report", "route.ts")).toMatch(guard("finalizeSamples"));
  });

  it("lets whoever fills in identities add a code, and only admins change or remove one", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "addMasterOption"), persona).toBe(
        persona === "LAB_ADMIN" || persona === "DATABASE" || persona === "PREPARATOR"
      );
    }
    expect(read("app", "api", "(lab)", "master-options", "route.ts")).toMatch(guard("addMasterOption"));
  });

  it("lets the database role and the preparator fill in a sample's identity, and nobody else", () => {
    for (const persona of PERSONAS) {
      expect(can(ACCOUNTS[persona], "editSampleIdentity"), persona).toBe(
        persona === "DATABASE" || persona === "PREPARATOR"
      );
    }
    expect(read("app", "api", "(lab)", "samples", "[code]", "identity", "route.ts")).toMatch(
      guard("editSampleIdentity")
    );
  });

  it("lets only the preparator scan", () => {
    expect(read("app", "api", "(lab)", "samples", "scan", "route.ts")).toMatch(guard("scanSamples"));
  });

  it("keeps the lab's data behind the lab, even where any lab role may read it", () => {
    for (const route of [
      ["analytics", "route.ts"],
      ["samples", "route.ts"],
      ["samples", "[code]", "route.ts"],
      ["samples", "lookup", "route.ts"],
      ["stages", "route.ts"],
      ["master-options", "route.ts"],
    ]) {
      expect(read("app", "api", "(lab)", ...route), route.join("/")).toMatch(guard("viewDashboard"));
    }
  });
});
