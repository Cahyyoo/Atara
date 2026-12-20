import { can, type Access } from "@/core/lib/auth/permissions";

/**
 * Whether the Sample ID and its parts are withheld from this account: the
 * analyst's, who works by Lab Code (workWithoutSampleIdent in capabilities.ts).
 *
 * Kept apart from ident-visibility.ts, which is server-only, so the screens
 * can word themselves by the same rule.
 */
export function hidesSampleIdentFor(access: Access): boolean {
  return can(access, "workWithoutSampleIdent");
}
