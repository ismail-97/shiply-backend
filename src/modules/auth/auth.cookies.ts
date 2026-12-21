import type { CookieOptions, Request, Response } from 'express';

/** `__Host-` prefix (Secure, Path=/, no Domain) in production; plain name over http in development. */
export function refreshCookieName(secure: boolean): string {
  return secure ? '__Host-rt' : 'rt';
}

function options(secure: boolean, maxAge?: number): CookieOptions {
  return {
    httpOnly: true, // not readable from JS: XSS can't steal the refresh token
    secure,
    sameSite: 'lax',
    path: '/',
    ...(maxAge ? { maxAge } : {}),
  };
}

export function setRefreshCookie(
  res: Response,
  secure: boolean,
  token: string,
  maxAgeMs: number,
): void {
  res.cookie(refreshCookieName(secure), token, options(secure, maxAgeMs));
}

export function clearRefreshCookie(res: Response, secure: boolean): void {
  res.clearCookie(refreshCookieName(secure), options(secure));
}

export function readRefreshCookie(req: Request, secure: boolean): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[refreshCookieName(secure)];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
