# Mission 1 · Sign-in and recovery

[All entries](README.md) · [Mission 1](001-010.md#entry-1) · [Current live evidence](../mission-plan/first-nine.md)

The August checklist has 16 named outcomes. Eleven have a completion claim and a browser specification in the repository. A claim does not establish a passing production run. The remaining five are review targets. Check current behavior before assigning implementation work.

**First decision**  Confirm which email service actually delivers Playbook messages and how the required password protection will be satisfied within budget. No upgrade is authorized.

**First run**  Use a designated test account. Request a reset, confirm receipt, follow the valid link, sign in with the changed password, log out, then confirm the old link and private page cannot be reused. Record the release, device and redacted result.

## 1 · Login

Successful credentials route through canonical profile authority and invalid credentials remain on /login.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-login.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-login.spec.ts)

## 2 · Signup

The public signup route creates an account, hands off to email confirmation, and routes the confirmed family role into canonical onboarding.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-signup.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-signup.spec.ts)

## 3 · Google Login

Google OAuth starts from /login, returns through /auth/callback, and reaches canonical onboarding or the existing profile's OS route.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-google-login.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-google-login.spec.ts)

## 4 · Password Reset

The login recovery link opens /reset-password, which moves from a public request form to credential update only after a valid recovery link is exchanged.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-password-reset.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-password-reset.spec.ts)

## 5 · Remember Me

The public /login route establishes the session and successful profile authority routes the remembered identity to /dashboard.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-remember-me.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-remember-me.spec.ts)

## 6 · Logout

Authenticated desktop and mobile navigation signs the user out and performs a document-safe redirect from /dashboard to /login.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-logout.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-logout.spec.ts)

## 7 · Session Timeout

Authenticated routes mount the inactivity guard and expired sessions return to the login route with a timeout reason.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-session-timeout.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-session-timeout.spec.ts)

## 8 · Close Browser Logout

Opening the protected /dashboard route after the browser-session cookie is discarded returns the user to /login.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-close-browser-logout.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-close-browser-logout.spec.ts)

## 9 · CAPTCHA

The public signup route renders the CAPTCHA security gate.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-captcha.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-captcha.spec.ts)

## 10 · PKCE

The public login route initiates PKCE and the callback route completes the one-time exchange.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-pkce.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-pkce.spec.ts)

## 11 · Email Verification

The canonical check-email route hands signup and email verification tokens to the auth callback and routes verified users into canonical onboarding or their authorized OS.

[Implementation claim](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/pbos/readiness/048-phase-01-item-email-verification.json) · [Browser specification](https://github.com/sgwalton87/playbook-platform/blob/c6e889150dd30c27712ec5cb6ae23ba73ae57bfb/tests/acceptance/pbos-email-verification.spec.ts)

## 12 · Hostinger Email

Deliver verification and recovery messages to a controlled mailbox. Record sender, time and result without tokens. Confirm the actual provider before treating Hostinger as required.

## 13 · Email Templates

Inspect both templates. Confirm the production domain, correct action, expiry, reuse rejection and mobile layout.

## 14 · Role Selection

Choose a role, interrupt sign-up and resume. Reload and verify the saved role and dashboard without privilege escalation.

## 15 · Authentication Security Testing

Verify account enumeration resistance, session revocation and leaked-password protection. The last review found the hosted control disabled. Resolve the plan constraint or document an approved equivalent before closing.

## 16 · Authentication Mobile Testing

Complete sign-up, recovery, return login and logout on an actual phone. Check keyboard, touch, errors and the back button after logout.
