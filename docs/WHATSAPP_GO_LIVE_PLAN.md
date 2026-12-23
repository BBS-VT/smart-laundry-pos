# WhatsApp go-live plan

Work remaining before WhatsApp notifications go live, after WhatsPoints was
moved behind a Cloudflare Tunnel (`docs/WHATSPOINTS_DEPLOYMENT.md`).

Recommended order. Step 4 blocks go-live; the others are smaller and can go
first.

| # | Work | Size | Blocks go-live |
|---|---|---|---|
| 1 | Fork and pin WhatsPoints | S | no |
| 2 | Verify sender registration end to end | S | no |
| 3 | Per-store country code | M | for non-Indonesian stores |
| 4 | Server-side sessions; authorise the WhatsApp functions | L | **yes** |

---

## 1. Fork and pin WhatsPoints

**Problem:** `deploy/whatspoints/docker-compose.yml` builds upstream `main`.
Any upstream push changes what you deploy, and upstream has no releases.

**Plan**
1. Fork `fahrudina/whatspoints` into the organisation.
2. In the fork, add a GitHub Actions workflow that builds the Dockerfile and
   pushes `ghcr.io/<org>/whatspoints:<tag>` on every `v*` tag.
3. Tag the commit you test against (`v0.1.0`).
4. Change the compose file to use `image: ghcr.io/<org>/whatspoints:v0.1.0`
   instead of `build:`. That gives faster deploys, the same bits every time,
   and one-line rollback.
5. Sync from upstream on purpose: merge `upstream/main` into a branch, test,
   tag, then bump the tag in compose.

The fork is also where WhatsPoints-side fixes from steps 2–3 land, and
they can be offered back upstream as PRs.

## 2. Verify sender registration end to end

**Known:** upstream `internal/presentation/router.go` registers
`/api/register-sender-qr`, `/api/register-sender-code` and
`/api/register-sender-status/:sessionId` behind Basic Auth. They only exist
when the server is built with `NewRouterWithRegistration` (`api/server.go`).

**Plan**
1. In the fork, confirm `main.go` uses the constructor that registers these
   routes. If it doesn't, change it.
2. After deploying, smoke-test through the tunnel with the service token:
   `POST /api/register-sender-code` with a test number, then poll
   `/api/register-sender-status/:sessionId`.
3. Confirm the key format: `from` in `/api/send-message` is looked up as a
   **sender ID** (`ClientManager.GetClient`). The POS sends
   `stores.wa_sender_id`, then runs it through
   `WhatsAppClient.formatPhoneNumber` in `src/integrations/whatsapp/service.ts`.
   That's only correct while sender IDs are phone digits. Check what
   `register-sender-status` returns as `sender_id` and whether `GetClient`
   keys on the same value. If they differ, stop formatting `from`.
4. Run through the store-settings UI (`WhatsAppSenderCard`) once for QR and
   once for pairing code.

## 3. Per-store country code

**Problem:** phone normalisation assumes Indonesia (`62`) in
`WhatsAppClient.formatPhoneNumber` (`src/integrations/whatsapp/client.ts`),
its callers (`service.ts`, `useWhatsAppSenderRegistration.ts`), the order
search in `useOrdersOptimized.ts`, and validation error messages.
`WHATSAPP_DEFAULT_COUNTRY_CODE` fixes only the Vercel functions. A global
setting is wrong anyway: stores in different countries share one
deployment.

**Plan**
1. Migration: `ALTER TABLE stores ADD COLUMN country_code TEXT NOT NULL DEFAULT '62'`
   with a `CHECK (country_code ~ '^[0-9]{1,3}$')`. Existing stores keep
   today's behaviour. Add it to `get_user_stores` / `get_user_stores_by_userid`.
2. Store settings UI: a country picker (start with ZA `27` and ID `62`).
3. Pass `currentStore.country_code` to every `formatPhoneNumber` call and
   to the order-search normalisation. Make the parameter required so the
   compiler catches every call site you missed.
4. Server side: once step 4 is done, the functions know the caller's store,
   so they read `country_code` from it.
   `WHATSAPP_DEFAULT_COUNTRY_CODE` stays only as a fallback.
5. Data check: existing customer phone numbers saved under the wrong
   assumption. Run a one-off query to find ZA-store customers whose numbers
   start with `62`, and fix them by hand.

## 4. Server-side sessions; authorise the WhatsApp functions (go-live blocker)

**Problem:** the session token is generated in the browser
(`authService.generateToken()`) and stored only in localStorage. The server
never sees it and can't check it, so `/api/whatsapp-send` and
`/api/wa-sender-register` can't tell who is calling. The Google sign-in path
also trusts identity claims decoded in the browser. Its migration says the
ID token is not verified on the server, and that has to change in the same
piece of work.

**Target design**

```
login (password)  → RPC login_with_password  ─┐
login (Google)    → api/auth-google.js         ├─► app_sessions row; opaque token
                    (verifies Google ID token) ─┘   returned to the client
client            → Authorization: Bearer <token> on /api/whatsapp-* calls
api/_session.js   → validate token (service role) → user → allowed stores
WhatsApp function → require store_id; caller may act for it;
                    from == stores.wa_sender_id; owner-only for registration
```

**Database (one migration)**
- `app_sessions (id uuid pk, token_hash bytea unique, user_id uuid fk,
  created_at, expires_at, revoked_at, user_agent text)`. Enable RLS and add
  **no** policies, so only `SECURITY DEFINER` functions or the service role
  can touch it.
- `login_with_password(email, password)`: checks credentials as
  `verify_user_credentials` does, creates a session with
  `gen_random_bytes(32)`, stores `sha256(token)`, and returns the token once.
- `create_session_for_user(user_id)`: `REVOKE EXECUTE` from
  `anon, authenticated`; only the service role calls it, after verifying
  Google.
- `validate_session(token)`: returns `user_id, role` for a live session.
  Service role only.
- `revoke_session(token)`: for logout.
- Remove `EXECUTE` on `signin_with_google` from `anon` and `authenticated`.
  Its logic moves behind `api/auth-google.js`.

**Vercel functions**
- `api/auth-google.js`: verify the ID token with `google-auth-library`
  (`verifyIdToken`, audience = the OAuth client ID), then run the
  find-or-create logic and `create_session_for_user` with
  `SUPABASE_SERVICE_ROLE_KEY`.
- `api/_session.js`: `requireSession(req)` reads `Authorization: Bearer`,
  calls `validate_session`, and resolves the user's stores (owned via
  `stores.owner_id`, staff via `users.store_id`).
- `api/whatsapp-send.js`: require `store_id`; caller must have access to
  it; `from`, if present, must equal that store's `wa_sender_id`. Add a
  per-store rate limit (a Postgres counter is enough to start).
- `api/wa-sender-register.js`: caller must **own** the store; return a
  registered sender only if it belongs to that store.
- New server-only env vars: `SUPABASE_SERVICE_ROLE_KEY` and
  `GOOGLE_CLIENT_ID` (same value as `VITE_GOOGLE_CLIENT_ID`).

**Client**
- `authService`: save the server-issued token instead of `generateToken()`,
  call `revoke_session` on sign-out, and route Google sign-in through
  `/api/auth-google`.
- `WhatsAppClient` (fetch and the `CapacitorHttp` path) and
  `WhatsAppSenderClient`: send `Authorization: Bearer` and `store_id`.

**Rollout** (cached PWA bundles and installed Android builds stay on the old
client for a while)
1. Ship the server side with `WHATSAPP_REQUIRE_SESSION=false`: check the
   token if present, and log calls without one.
2. Ship the client. Bump the service-worker cache version and publish a new
   Android build.
3. When the unauthenticated-call logs go quiet (or after a fixed date),
   set `WHATSAPP_REQUIRE_SESSION=true` and drop the old Google RPC grants.

**Out of scope, but note it:** the browser still talks to Supabase with the
anon key, so table access depends on RLS policies, not these sessions.
Audit them separately.

**Tests**
- Unit (vitest, `api/**/*.test.js`): `requireSession` (missing, expired,
  revoked, valid), store access (owner, staff, other store), `from`
  mismatch, owner-only registration.
- Manual: two stores and two users; confirm user A can't send as, or
  register for, store B. Confirm a forged Google credential is rejected.
