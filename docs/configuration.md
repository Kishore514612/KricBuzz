# Krikbuzz Live configuration

This document lists the configuration needed to run the app locally and in
production. Keep real credentials in ignored environment files or a secret
manager; do not commit them.

## Database setup (no Docker required)

The API requires PostgreSQL. If PostgreSQL is already installed on Windows:

1. Confirm the PostgreSQL service is running. Find its service name with:

   ```powershell
   Get-Service *postgres*
   ```

   If needed, start the displayed service from an elevated PowerShell prompt:
   `Start-Service <service-name>`.
2. Confirm the client tools are available and the server accepts connections:

   ```powershell
   psql --version
   pg_isready -h localhost -p 5432
   ```

   If `pg_isready` is not on `PATH`, run it from the PostgreSQL `bin`
   directory. Use your configured host and port if they differ.
3. Create an application role and database, substituting your PostgreSQL
   administrator account if it is not named `postgres`:

   ```powershell
   createuser -h localhost -p 5432 -U postgres --pwprompt kricbuzz
   createdb -h localhost -p 5432 -U postgres -O kricbuzz kricbuzz
   ```

   `createuser` prompts you to enter and confirm a password. Use that password
   in the connection string below. If the role or database already exists,
   skip creation and use the existing credentials.
4. Set `DATABASE_URL` in the repository-root `.env`. For a PostgreSQL server
   on this computer using port 5432:

   ```dotenv
   DATABASE_URL=postgresql://kricbuzz:<your-password>@localhost:5432/kricbuzz
   ```

   Replace `<your-password>`; URL-encode reserved characters in it.
5. From the repository root, apply the schema and insert demo data:

   ```powershell
   npm run db:migrate
   npm run db:seed
   ```

6. Verify the seeded match and player roster:

   ```powershell
   psql -h localhost -p 5432 -U kricbuzz -d kricbuzz -c "SELECT id, status, current_cycle FROM cricket_match;"
   psql -h localhost -p 5432 -U kricbuzz -d kricbuzz -c "SELECT count(*) AS players FROM player;"
   ```

   The match query should show `demo`; the player count should be 22.

If you do not yet have PostgreSQL installed, install PostgreSQL for Windows
and then follow these steps. The included `compose.yaml` is optional; it is
not needed for this setup.

## Redis setup on Windows

Redis is also required. Docker is not required. The
[Redis Windows installation guide](https://redis.io/docs/latest/operate/oss_and_stack/install/archive/install-redis/install-redis-on-windows/)
documents two Windows options:

- Install [Memurai](https://www.memurai.com/), Redis-compatible software for
  Windows. Configure it to listen on `localhost:6379`, or update `REDIS_URL`
  if you choose a different endpoint.
- Or install WSL2 with Ubuntu and install Redis inside it. From an elevated
  PowerShell prompt, install WSL if needed with `wsl --install -d Ubuntu`,
  restart if Windows asks, then run in the Ubuntu terminal:

  ```bash
  sudo apt update
  sudo apt install redis-server
  sudo service redis-server start
  redis-cli ping
  ```

  Redis should reply `PONG`. With WSL2 localhost forwarding enabled, the
  Windows API can use `redis://localhost:6379`. If you configured a different
  host, port, or password, update `REDIS_URL` in `.env`.

Check that the Windows host can reach Redis with:

```powershell
Test-NetConnection localhost -Port 6379
```

The result should show `TcpTestSucceeded: True`.

## Local setup

1. From the repository root, copy the example environment file:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Generate a private JWT signing secret:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Put the output in `JWT_SECRET`. It must be at least 32 characters.

3. Edit `.env` and set `ADMIN_EMAIL` and `ADMIN_PASSWORD` if you want an admin
   account for the simulator. The password must be at least 8 characters.
4. Start PostgreSQL and Redis using the setup steps above, install
   dependencies, apply the schema, seed demo data, and run the API and web
   client:

   ```powershell
   npm install
   npm run db:migrate
   npm run db:seed
   npm run dev
   ```

## Environment variables

| Variable | Required | Purpose and default |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string; use the database role and password created above. |
| `REDIS_URL` | Yes | Redis connection string. Local default is `redis://localhost:6379`. |
| `JWT_SECRET` | Yes | Private token-signing secret, at least 32 characters. Tokens expire after 24 hours. |
| `API_PORT` | No | NestJS API listen port; defaults to `3001`. |
| `WEB_ORIGIN` | No | Exact browser origin allowed by API CORS; defaults to `http://localhost:3000`. |
| `ADMIN_EMAIL` | For admin access | Email for the seeded admin. Leave empty to skip creating/updating an admin. |
| `ADMIN_PASSWORD` | For admin access | Admin password, at least 8 characters. |
| `ADMIN_NAME` | No | Admin display name; defaults to `Krikbuzz Admin`. |
| `GEMINI_API_KEY` | No | Gemini credential for Ask, chat moderation, and generated commentary. |
| `GEMINI_MODEL` | No | Gemini model; code default is `gemini-3.1-flash-lite`. |
| `GROQ_API_KEY` | No | Groq credential used as the AI fallback. |
| `GROQ_MODEL` | No | Groq model; code default is `openai/gpt-oss-20b`. |
| `LOCAL_BLOCKLIST` | No | Optional comma-separated extra blocked terms for chat. The built-in blocklist is used when empty. |
| `VAPID_PUBLIC_KEY` | For push alerts | Public Web Push key used by the browser subscription. |
| `VAPID_PRIVATE_KEY` | For push alerts | Secret Web Push key; keep it only in the ignored `.env` file. |
| `VAPID_SUBJECT` | For push alerts | Contact URI for Web Push, such as `mailto:admin@example.com`. |

AI keys are optional for local startup. Ask falls back to keyword matching and
commentary falls back to templates. Chat moderation fails closed and returns
`503 MODERATION_UNAVAILABLE` when moderation cannot run.

## Wicket push alerts

Push alerts are optional and require a browser that supports Web Push. Generate
a VAPID key pair from the repository root:

```powershell
node -e "console.log(JSON.stringify(require('web-push').generateVAPIDKeys(), null, 2))"
```

Put the generated `publicKey` in `VAPID_PUBLIC_KEY` and `privateKey` in
`VAPID_PRIVATE_KEY` in `.env`, and set `VAPID_SUBJECT` to a contact address.
Keep the private key secret. Apply the database migration with `npm run
db:migrate`, restart the API and web client, then choose **Enable wicket
alerts** in the match centre and allow notifications in the browser. Push is
disabled until all three VAPID settings are configured. Browsers permit push
on `localhost`; deployed sites must use HTTPS.

## Web client URL

The web client defaults to `http://localhost:3001/api`. For a different API
address, configure `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` for local
Next.js development, or in the web build environment for production. Use the
API base URL ending in `/api`; the WebSocket URL is derived from it. This
variable is public and must not contain credentials.

## Installable web app

Open the match centre on `localhost` or a site served over HTTPS, then use the
browser's **Install app** option. The service worker caches the app shell and
static assets only; API requests, including authentication and chat, remain
network-only. The latest scorecard is saved in the browser for offline viewing,
and the client requests balls after its last saved sequence when connectivity
returns.

## Production notes

- Replace all local database and Redis credentials with private production
  credentials; set `DATABASE_URL` and `REDIS_URL` accordingly.
- Generate a unique `JWT_SECRET` and provide secrets through the deployment
  platform, not a checked-in file.
- Set `WEB_ORIGIN` to the exact HTTPS origin serving the web app, and set
  `NEXT_PUBLIC_API_URL` to the HTTPS API base URL before building the web app.
- Set `NODE_ENV=production`. The API enforces HTTPS and assumes one trusted
  reverse-proxy hop; configure the proxy to forward the protocol correctly.
- Configure at least one AI provider if chat moderation must be available.
- `npm run db:migrate` applies the schema; `npm run db:seed` inserts the demo
  match and players and creates or updates the admin if both admin variables
  are set.
