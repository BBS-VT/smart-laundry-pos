# Deploying WhatsPoints privately behind a Cloudflare Tunnel

Smart Laundry POS sends WhatsApp messages through a separate
[WhatsPoints](https://github.com/fahrudina/whatspoints) server. WhatsPoints
keeps a live WhatsApp session per linked number, so it must run as an
always-on service. It **cannot** run on Vercel.

This guide runs it with no public ports. Cloudflare Access only lets
through requests carrying a service token, and only the POS's Vercel
functions hold that token.

```
Browser / app ──► Vercel: /api/whatsapp-send, /api/wa-sender-register
                     │  Basic Auth + CF-Access-Client-Id/Secret
                     ▼
            Cloudflare Access (rejects anything without the token)
                     │
                     ▼  Cloudflare Tunnel (outbound-only from your server)
            cloudflared ──► WhatsPoints on localhost:8080  (no open ports)
```

## 1. Host

Any always-on Docker host works: a small VPS, Fly.io, Railway, or a machine
in the office. Requirements:

- Docker + Docker Compose
- Outbound internet (no inbound ports or firewall openings needed)
- **One instance only.** Don't scale it horizontally.

## 2. Create the tunnel

In the Cloudflare dashboard → **Zero Trust → Networks → Tunnels**:

1. **Create a tunnel** → type *Cloudflared* → name it `whatspoints`.
2. Copy the install **token** (the long `eyJ...` string). It goes in
   `CLOUDFLARE_TUNNEL_TOKEN`.
3. Add a **public hostname**, e.g. `wa.yourdomain.co.za`, with service
   `HTTP` → `localhost:8080`. `cloudflared` shares WhatsPoints' network
   namespace in the compose file, so `localhost` is correct.

The domain must be on Cloudflare (free plan is fine).

## 3. Lock it down with Cloudflare Access

Without this step the tunnel hostname is public (Basic Auth only).

1. **Zero Trust → Access → Service credentials → Service Tokens → Create**.
   Name it `smart-laundry-vercel`. Copy the **Client ID** and **Client
   Secret** now; the secret is shown once.
2. **Zero Trust → Access → Applications → Add → Self-hosted**:
   - Domain: `wa.yourdomain.co.za` (whole host, no path).
   - Add a policy with **Action: Service Auth**, include → **Service
     Token** → `smart-laundry-vercel`.
   - Don't add any "Allow" policy for people. Nobody should reach this host
     in a browser.
3. Check that a plain request is refused:
   ```bash
   curl -i https://wa.yourdomain.co.za/health
   # expect 302 to *.cloudflareaccess.com or 403, NOT {"status":"ok"}
   ```
   With the token it should get through:
   ```bash
   curl -i https://wa.yourdomain.co.za/health \
     -H "CF-Access-Client-Id: <id>" -H "CF-Access-Client-Secret: <secret>"
   ```

## 4. Run WhatsPoints

On the host, copy `deploy/whatspoints/` from this repo, then:

```bash
cd deploy/whatspoints
cp env.example .env       # fill in Basic Auth, Supabase DB and tunnel token
docker compose up -d --build
docker compose logs -f
```

Notes:
- The compose file builds from the upstream repo's `main` branch. Pin a
  commit SHA (`...whatspoints.git#<sha>`) once you have a working version.
- WhatsPoints stores senders and sessions in Postgres (the `SUPABASE_*`
  settings). It can share this POS's Supabase project, but its own project
  keeps the two apart. Session data is also kept in the `whatsapp_data`
  volume. Back it up and don't delete it, or every number must be re-linked.
- **Sender registration over HTTP.** The POS calls
  `POST /api/register-sender-qr`, `POST /api/register-sender-code` and
  `GET /api/register-sender-status/:sessionId`. Upstream registers these in
  `internal/presentation/router.go`, behind Basic Auth. They only exist when
  the server is built through `NewRouterWithRegistration`, so smoke-test
  them once after deploying (step 3 of `docs/WHATSAPP_GO_LIVE_PLAN.md`). If
  they return 404, register numbers from the CLI instead:
  `docker compose exec whatspoints ./whatspoints -add-sender-code=+27821234567`.
- WhatsPoints also serves unauthenticated web pages (`/`, `/dashboard`,
  `/register`). The Access application covers the whole hostname, so these
  are not reachable from outside either.

## 5. Configure Vercel

Project → Settings → Environment Variables (Production, and Preview if used):

| Variable | Value |
|---|---|
| `WHATSAPP_API_URL` | `https://wa.yourdomain.co.za` |
| `WHATSAPP_USERNAME` / `WHATSAPP_PASSWORD` | same as `API_USERNAME` / `API_PASSWORD` |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` | the service token |
| `WHATSAPP_DEFAULT_COUNTRY_CODE` | `27` (South Africa) |
| `WHATSAPP_ALLOWED_ORIGINS` | `https://your-pos-domain` (comma-separated list) |

Redeploy. If the token is wrong or missing, the functions return
`502 WhatsApp API rejected by Cloudflare Access - check CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET`.

For local `npm run dev`, put the same `CF_ACCESS_*` values in `.env`. The
Vite dev proxy sends them too.

## Security status

Protected:
- The WhatsPoints host has no open ports. Only requests carrying the
  service token reach it. The token and Basic Auth credentials live only in
  Vercel's server-side environment.

Not yet protected:
- `/api/whatsapp-send` and `/api/wa-sender-register` on Vercel don't check
  who is calling them. `WHATSAPP_ALLOWED_ORIGINS` stops other websites
  using them from a browser, but not scripts or `curl`. Fixing this needs
  server-side sessions: the app's login token is generated in the browser
  and never stored on a server, so the functions can't validate it today.
  Until then, anyone who finds the endpoint can send messages from your
  linked numbers.
- `WHATSAPP_DEFAULT_COUNTRY_CODE` only affects the Vercel functions. The
  browser-side formatter (`WhatsAppClient.formatPhoneNumber` in
  `src/integrations/whatsapp/client.ts`) still defaults to `62`.
