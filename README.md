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
npm run build:css
npm start
```

Tailwind utilities are compiled locally into `Assets/tailwind.css`, so the
storefront layout does not depend on a browser CDN. Rebuild the stylesheet after
changing utility classes. Render and Vercel run this build as part of deployment.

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

## Deployment

`render.yaml` defines the Render web service. It installs dependencies with
`npm install`, starts the app with `npm start`, and supplies `PORT=10000`.

`vercel.json` configures the same Express app as a Vercel Node.js function and
routes storefront and API requests through it. Vercel's function filesystem is
ephemeral, so the JSON-backed API data is stored under `/tmp` there and is not
persistent across deployments or function instances. Use a persistent database
before relying on Vercel for production marketplace data.
