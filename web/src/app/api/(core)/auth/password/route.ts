import bcrypt from "bcryptjs";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { changePasswordSchema } from "@/core/lib/validation";
import { readJsonBody } from "@/core/lib/http/api-request";
import { consumeAttempt, resetAttempts } from "@/core/lib/http/rate-limit";
import { recordSignIn, SignInOutcome } from "@/core/lib/auth/sign-in-audit";
import { endUserSessions } from "@/core/lib/auth/user-session";
import { WRONG_PASSWORD_CODE } from "@/core/lib/auth/session-codes";

/** Guesses at the current password from a session somebody left open. */
const PASSWORD_CHANGE_LIMIT = { limit: 5, windowMs: 15 * 60 * 1000 };

/**
 * Somebody changing their own password.
 *
 * The current password is asked for even though the session is good: an
 * unlocked laptop should not be enough to take an account over. A wrong one
 * is a 400, not a 401 -- the session is fine, and the phone treats any 401 as
 * "signed out".
 *
 * Every other device the account is signed in on is ended (PASSWORD_CHANGED),
 * since a password is usually changed because somebody else may know it. The
 * device the change was made on stays signed in.
 */
export const POST = route({}, async ({ request, session }) => {
  const limitKey = `password:${session.userId}`;
  if (!consumeAttempt(limitKey, PASSWORD_CHANGE_LIMIT)) {
    throw new ApiError("Too many attempts. Please wait a few minutes.", 429);
  }

  const body = changePasswordSchema.parse(await readJsonBody(request));

  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { password: true },
  });
  if (!user) {
    throw new ApiError("User not found.", 404);
  }
  if (!(await bcrypt.compare(body.currentPassword, user.password))) {
    throw new ApiError("Your current password is incorrect.", 400, WRONG_PASSWORD_CODE);
  }

  await prisma.user.update({
    where: { id: session.userId },
    data: { password: await bcrypt.hash(body.newPassword, 10) },
  });
  const endedSessions = await endUserSessions(session.userId, "PASSWORD_CHANGED", {
    exceptSessionId: session.sessionId,
  });
  await recordSignIn({
    userId: session.userId,
    outcome: SignInOutcome.PASSWORD_CHANGED,
    headers: request.headers,
  });
  resetAttempts(limitKey);

  return jsonSuccess({ endedSessions });
});
