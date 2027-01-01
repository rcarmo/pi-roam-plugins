# Changelog

## [0.1.4] - 2027-01-01

- Keep Turnstile sign-in in the Android home-screen app and reopen Preferences after signing in there with a passkey from Preferences.
- Match Pi Roam’s sign-in controls and typography. The page follows light and dark mode without losing your place or inputs.

## [0.1.3] - 2026-12-29

- Mark the plugin experimental and say so at the top of its README. No behaviour change.

## [0.1.2] - 2026-12-29

- Harden stored credentials across upgrades. A legacy passkey that has not yet signed in at its host no longer counts as the last usable sign-in method, so it cannot be the reason codes or another passkey may be removed. It still signs in at the `PI_TURNSTILE_ORIGIN` host and counts from then on.
- Deleting people now removes their authenticator secrets from the vault before Turnstile forgets them. If the vault is not ready or a removal fails, the accounts stay and Pi's removal job tries again while Turnstile is on, instead of leaving the secrets behind.
- Replacing or turning off authenticator codes removes the old secret even when ending its sessions fails. Turnstile ends any sessions it could not end the next time it starts.
- Saving checks the whole credential state against its schema and copies every field, so a field added by a later version is saved rather than ignored. Migrating early pilot data still refuses unknown fields.
- No stored-data shape changes: this version can be downgraded to 0.1.1 or 0.1.0.

## [0.1.1] - 2026-12-29

- Add **Sign in with Turnstile** to Pi Roam’s **Signed out** screen on registered direct HTTPS addresses. The link is hidden when Turnstile is off or paused. Native owner recovery stays available.

## [0.1.0] - 2026-12-28

- First public release. Add passkeys and authenticator-code sign-in to existing Pi Roam accounts from direct, registered HTTPS addresses.
- Manage methods and owner approvals in Preferences. Emergency pause finishes ending Turnstile sessions before it allows sign-in to resume.
