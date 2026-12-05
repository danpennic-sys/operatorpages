# Operator Pages Account Service (PoC)

Isolated Cloudflare Worker proof-of-compatibility for WorkOS AuthKit.

## Scope

- Hosted AuthKit redirect (`/login`, `/register`)
- Callback (`/callback`)
- Secure httpOnly session cookie
- Protected profile (`/profile`)
- Sign-out (`/logout`)

No production configuration. No secrets in this repository.

## Local development

```bash
cd account-service
npm install
npx wrangler secret put WORKOS_CLIENT_ID
npx wrangler secret put WORKOS_API_KEY
npx wrangler secret put WORKOS_COOKIE_PASSWORD
npx wrangler dev
```

Set the AuthKit redirect URI in the WorkOS dashboard to the local callback (e.g. `http://localhost:8787/callback`).

## Verification gates

1. Registration / sign-in via hosted AuthKit
2. Session cookie set and readable only by the Worker
3. `/profile` returns the authenticated user
4. Sign-out clears the cookie and ends the WorkOS session
5. Account isolation (one user cannot see another)

Main branch and the static site remain untouched.
