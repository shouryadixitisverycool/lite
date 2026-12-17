import type { Session, SignInResult } from "@/account/client";

/** A null message means the user backed out, so there is nothing to show. */
export type LocalSave = { ok: true } | { ok: false; message: string | null };

/**
 * The account form's submit. The server spends the invite when it registers
 * an account, so after a failed local save a retry reuses that session and
 * only redoes the local writes.
 */
export function createAccountSubmit(
  saveLocally: (session: Session, created: boolean) => Promise<LocalSave>,
) {
  let registered: Session | null = null;
  return async (
    creating: boolean,
    authenticate: () => Promise<SignInResult>,
  ): Promise<
    | { ok: true; session: Session; created: boolean }
    | { ok: false; message: string | null }
  > => {
    let session = creating ? registered : null;
    if (!session) {
      const result = await authenticate();
      if (!result.ok) return result;
      session = result.session;
      if (creating) registered = session;
    }
    const saved = await saveLocally(session, creating);
    return saved.ok ? { ok: true, session, created: creating } : saved;
  };
}
