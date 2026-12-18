import bcrypt from "bcryptjs";
import { prisma } from "@/core/lib/prisma";
import { jsonSuccess, ApiError } from "@/core/lib/http/api-response";
import { route } from "@/core/lib/http/api-route";
import { requireManagedUser } from "@/modules/system/lib/managed-user";
import { USER_SELECT } from "@/modules/system/lib/user";
import { readJsonBody } from "@/core/lib/http/api-request";
import { setUserPasswordSchema } from "@/modules/system/validation";
import { endUserSessions } from "@/core/lib/auth/user-session";
import { recordSignIn, SignInOutcome } from "@/core/lib/auth/sign-in-audit";

/**
 * A forgotten password: the administrator types a new one and tells its
 * owner. A lockout is cleared with it, and every device still signed in is
 * signed out -- whoever had the old password is out with it.
 *
 * Not for an administrator's own account: they change theirs like anybody,
 * with the current one.
 */
export const POST = route<{ id: string }>({ capability: "manageUsers" }, async ({ request, session, params }) => {
  const { id } = params;

  if (id === session.userId) {
    throw new ApiError("Change your own password from your account menu instead.", 400);
  }

  await requireManagedUser(session, id);
  const body = setUserPasswordSchema.parse(await readJsonBody(request));

  const user = await prisma.user.update({
    where: { id },
    data: {
      password: await bcrypt.hash(body.password, 10),
      failedLoginAttempts: 0,
      lockedUntil: null,
    },
    select: USER_SELECT,
  });

  const ended = await endUserSessions(id, "ADMIN_ENDED");
  if (ended > 0) {
    await recordSignIn({
      userId: id,
      outcome: SignInOutcome.SESSION_ENDED_BY_ADMIN,
      headers: request.headers,
    });
  }

  return jsonSuccess(user);
});
