'use strict';
/**
 * STUB. Not called anywhere. Invitations are NOT emailed today: the creating super admin copies the one-time link and
 * sends it to the person themselves.
 *
 * To add email later:
 *   1. implement send() below (SMTP, a provider API, ...),
 *   2. call it from team.service.js right after an invite is created or re-issued (it already has the invite URL),
 *   3. keep the rule that the raw token/URL is never written to logs or to the audit log.
 *
 * Interface:  send({ to, username, role, inviteUrl, expiresAt }) -> Promise<void>
 */
async function send(/* { to, username, role, inviteUrl, expiresAt } */) {
  throw new Error('Invitation email is not configured.');
}
module.exports = { send };
