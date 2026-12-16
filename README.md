# Zomax Marketplace

Zomax Marketplace is a small Express application that serves the storefront HTML
and a JSON-backed API. Static pages are served from the repository root, and
persistent application data is stored in `data/` by default.

## Requirements

- Node.js 18 or newer
- npm

## Run locally

Install the locked dependencies and start the server:

```bash
npm ci
npm start
```

The app listens on `http://localhost:3000` by default. For development with
automatic restarts:

```bash
npm run dev
```

Set `PORT` to change the listening port:

```bash
PORT=8080 npm start
```

Set `DATA_DIR` to keep JSON data outside the repository. The directory and
missing JSON files are created automatically when the server starts.

```bash
DATA_DIR=/path/to/zomax-data npm start
```

The server health check is available at `/health`.

## Scripts

- `npm start` - run `server.js`
- `npm run dev` - run `server.js` with `nodemon`
- `npm test` - run the API integration tests

## Deployment

`render.yaml` defines the Render web service. It installs dependencies with
`npm install`, starts the app with `npm start`, and supplies `PORT=10000`.
The free Render service does not include a persistent disk by default, so use
Supabase or attach a persistent disk if deployment data must survive restarts.

`vercel.json` configures the same Express app as a Vercel Node.js function and
routes storefront and API requests through it. Vercel's function filesystem is
ephemeral, so Vercel deployments require Supabase for persistent API data and
product media:

1. Run `supabase/schema.sql` in the Supabase SQL Editor.
2. Add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to the Vercel project's
   Environment Variables for Preview and Production, then redeploy.
3. Keep the service-role key private; it is only read by the server.

The app uses Supabase's REST and Storage APIs through Node's built-in `fetch`.
When Supabase is configured, app data is stored in `public.zomax_data` and
uploaded product media goes to the public `zomax-product-media` bucket. Vercel's
`/health` endpoint returns `503` until both environment variables are set.
Local runs use the JSON files in `data/` unless Supabase is configured. The same
Supabase environment variables can be used on Render.
