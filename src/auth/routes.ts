/**
 * The Auth_Service's HTTP surface beside the RPC_Routes (design component 6):
 *
 * - `/auth/*`: Better Auth's own handler. Emailed links land here, and the phone uses
 *   `/auth/one-time-token/verify` to exchange a sign-in code for a Session_Token.
 * - `GET /auth/app-return`: where a used sign-in link lands. It holds the browser's fresh session only
 *   long enough to make a one-time code (3 minutes, single use), then hands that code to the app as
 *   `cread://signed-in?code=…`. The deep link never carries the 60-day Session_Token, because any app
 *   could claim the `cread://` scheme.
 * - `GET /auth/reset`: the small page an emailed password-reset link opens.
 * - `GET /auth/confirmed`: the page a used email-confirmation link opens.
 */
import type { Hono } from 'hono';

import type { Logger } from '../config/logger';
import { APP_RETURN_PATH, BASE_PATH, CONFIRMED_PAGE_PATH, RESET_PAGE_PATH, type Auth } from './auth';

export const APP_SCHEME = 'cread://';

export function mountAuth(app: Hono, auth: Auth, log: Logger): void {
  app.get(APP_RETURN_PATH, async (c) => {
    try {
      const { token } = await auth.api.generateOneTimeToken({ headers: c.req.raw.headers });
      return c.redirect(`${APP_SCHEME}signed-in?code=${encodeURIComponent(token)}`, 302);
    } catch (error) {
      log.info({ err: error instanceof Error ? error.message : 'unknown' }, 'sign-in link return without a session');
      return c.html(page('This link has expired', '<p>Sign-in links work once and for 15 minutes. Ask Cread for a new one.</p>'), 400);
    }
  });

  app.get(RESET_PAGE_PATH, (c) => {
    const token = c.req.query('token') ?? '';
    // the token is written into the page, so only Better Auth's own token alphabet is accepted
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(token) || c.req.query('error') !== undefined) {
      return c.html(page('This link has expired', '<p>Reset links work once and for 15 minutes. Ask Cread for a new one.</p>'), 400);
    }
    return c.html(page('Choose a new password', resetForm(token)));
  });

  app.get(CONFIRMED_PAGE_PATH, (c) =>
    c.req.query('error') !== undefined
      ? c.html(page('This link has expired', '<p>Ask Cread to send the confirmation again from the Account screen.</p>'), 400)
      : c.html(page('Email confirmed', '<p>Cread now uses this address. You can go back to the app.</p>')),
  );

  app.on(['GET', 'POST'], `${BASE_PATH}/*`, (c) => auth.handler(c.req.raw));
}

/** A plain page in the app's paper colours; no scripts but the reset form's. */
export function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Cread</title><style>body{margin:0;padding:48px 16px;background:#f3ead8;color:#2b2118;font:17px/1.5 Georgia,serif}
main{max-width:420px;margin:auto}h1{font-size:26px;font-weight:normal}input,button{font:inherit;width:100%;box-sizing:border-box;padding:12px;margin:6px 0;border:1px solid #2b2118;border-radius:4px;background:#fffaf0}
button{background:#2b2118;color:#f3ead8;cursor:pointer}#msg{min-height:1.5em}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

function resetForm(token: string): string {
  return `<form id="f"><input id="p" type="password" minlength="8" maxlength="128" required placeholder="New password (8 or more characters)" autocomplete="new-password">
<button>Save password</button><p id="msg" role="status"></p></form>
<script>document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();const m=document.getElementById('msg');
const r=await fetch('${BASE_PATH}/reset-password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({newPassword:document.getElementById('p').value,token:${JSON.stringify(token)}})});
m.textContent=r.ok?'Saved. Log in to Cread with your new password.':'That did not work. The link may have expired.';if(r.ok)e.target.querySelector('button').disabled=true;});</script>`;
}
