/**
 * The code a client switches on for the session answer that is not plain yes
 * or no. Here, with no server imports, so the browser can read it without
 * pulling the database client into its bundle.
 */

/** 401: a sign-in on another device ended this session. */
export const SESSION_REPLACED_CODE = "session-replaced";

/** 401: an administrator, or a password change, ended this session. */
export const SESSION_ENDED_CODE = "session-ended";

/** 400: the current password given for a password change was wrong. */
export const WRONG_PASSWORD_CODE = "wrong-password";

/** Why a session was ended for its device rather than by it. */
export type SessionEndedReason = "ADMIN_ENDED" | "PASSWORD_CHANGED";

export function isSessionEndedReason(value: unknown): value is SessionEndedReason {
  return value === "ADMIN_ENDED" || value === "PASSWORD_CHANGED";
}

/** The `reason` the sign-in page is sent, so it can say what happened. */
export const SIGN_IN_REASON = {
  replaced: "replaced",
  ADMIN_ENDED: "ended-admin",
  PASSWORD_CHANGED: "ended-password",
} as const;
