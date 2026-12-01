/**
 * Public pages the stores link to: `GET /privacy`, the privacy policy the Play listing names (the app's
 * `store/privacy-policy.md` is the same text). Plain HTML in the app's paper colours, no scripts.
 */
import type { Hono } from 'hono';

import { page } from '../auth/routes';

export const PRIVACY_PATH = '/privacy';
export const SUPPORT_EMAIL = 'issmuth@gmail.com';

const PRIVACY_BODY = `<p><em>Last updated: 1 December 2026</em></p>
<p>Cread is a reading app. This policy explains what Cread stores about you, why, and how to delete it.
Contact: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>

<h2>What we store</h2>
<ul>
<li><strong>Account:</strong> your email address and a password (stored only as a secure hash). If you sign in with Google, Google tells us your email address and name.</li>
<li><strong>Reader card:</strong> the reader name you choose and, if you add one, a photo for your card.</li>
<li><strong>Reading:</strong> the books on your shelves, your place in each book, pages read per day, streaks, goals, quests, checkpoint answers, margin notes, saved words and wax seals.</li>
<li><strong>People and groups:</strong> friends, clubs you join, races you take part in, and the leaderboard position from your weekly reading points.</li>
<li><strong>Book swaps:</strong> paper books you list (with an optional photo of the cover), swap requests, the chat that exists for an agreed swap, and meeting places you choose or save. We never read your device's location.</li>
<li><strong>Settings:</strong> your time zone, daily goal, privacy choices and notification choices.</li>
</ul>
<p>We do not collect advertising IDs, contacts, or device location, and Cread contains no ads and no analytics or tracking tools.</p>

<h2>Camera and photos</h2>
<p>Cread asks for the camera only when you scan a book's barcode or take a photo for your card or a book, and for your photos only when you pick one. A photo leaves your phone only when you save it to your card or a book.</p>

<h2>Who sees what</h2>
<p>Other readers see your reader name, card, and what your privacy settings allow (for example what you are reading, or your shelf of paper books, which only friends and club members can see). Swap chats are seen only by the two readers in the swap.</p>

<h2>Who processes it for us</h2>
<p>We do not sell or share your data. These providers store or deliver it for us:</p>
<ul>
<li><strong>Render</strong> (application hosting and database)</li>
<li><strong>Cloudflare</strong> (book files and uploaded photos)</li>
<li><strong>Resend</strong> (sign-in, password-reset and confirmation emails)</li>
<li><strong>Google</strong> (only if you choose Sign in with Google)</li>
</ul>
<p>All traffic between the app and our servers is encrypted (HTTPS).</p>

<h2>Keeping and deleting your data</h2>
<p>Your data is kept while you have an account. You can get a copy of your notes and saved words by email from <strong>Settings → Account → Export my notes and words</strong>, and delete your account and everything in it from <strong>Settings → Account → Delete my account</strong>. Deletion is permanent. You can also ask for a copy of all your data, or for deletion, by emailing <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>

<h2>Children</h2>
<p>Cread is not directed at children under 13, and we do not knowingly collect data from them.</p>

<h2>Changes</h2>
<p>If this policy changes, we will update the date at the top and tell you in the app.</p>`;

export function mountLegal(app: Hono): void {
  app.get(PRIVACY_PATH, (c) => c.html(page('Privacy policy', PRIVACY_BODY)));
}
