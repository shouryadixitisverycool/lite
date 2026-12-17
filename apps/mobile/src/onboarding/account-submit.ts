import type { Session, SignInResult } from "@/account/client";

/** A null message means the user backed out, so there is nothing to show. */
export type LocalSave = { ok: true } | { ok: false; message: string | null };

/**
 * The account form's submit. The server spends the invite when it registers
 * an account, so after a failed local save a retry with the same details
 * reuses that session and only redoes the local writes. `details` names the
 * server and username; edited details register again.
 */
export function createAccountSubmit(
  saveLocally: (session: Session, created: boolean) => Promise<LocalSave>,
) {
  let registered: { details: string; session: Session } | null = null;
  return async (
    creating: boolean,
    details: string,
    authenticate: () => Promise<SignInResult>,
  ): Promise<
    | { ok: true; session: Session; created: boolean }
    | { ok: false; message: string | null }
  > => {
    let session =
      creating && registered?.details === details ? registered.session : null;
    if (!session) {
      const result = await authenticate();
      if (!result.ok) return result;
      session = result.session;
      if (creating) registered = { details, session };
    }
    const saved = await saveLocally(session, creating);
    return saved.ok ? { ok: true, session, created: creating } : saved;
  };
}
