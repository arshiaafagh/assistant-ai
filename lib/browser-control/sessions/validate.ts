/**
 * Detect login redirects after restoring a session.
 *
 * If the platform redirected the restored session to a login page, the
 * caller should discard the saved session row and re-auth.
 *
 * See 08-credentials-and-sessions.md.
 */

const LOGIN_PATH_REGEX = /\/(login|signin|sign-in|auth|account\/login)/i;

export function isOnLoginPage(url: string): boolean {
  try {
    return LOGIN_PATH_REGEX.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
