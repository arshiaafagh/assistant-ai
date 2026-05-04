/**
 * Minimal browser-context cookie surface used by sessions/{persist,restore}.
 *
 * Compatible with @playwright/test's BrowserContext (which is what stagehand v3
 * exposes via stagehand.context). We keep our own type to avoid a hard
 * @playwright/test type dependency in this layer.
 */

export type SessionCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix seconds. -1 / 0 if session cookie. */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: "Strict" | "Lax" | "None";
};

export type SessionContext = {
  cookies(): Promise<SessionCookie[]>;
  addCookies(cookies: SessionCookie[]): Promise<void>;
};

export type SessionBlob = {
  cookies: SessionCookie[];
  capturedAt: number;
};
