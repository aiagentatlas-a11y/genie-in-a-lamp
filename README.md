# Genie in a Lamp 🪔

A wish-based shopping platform. A user submits what they want plus a max price,
puts down a deposit, and the "genie" hunts across marketplaces (eBay, Craigslist,
and others) until it finds the item at or under that price. Service fee is **10%**.

## Current state — skeleton only

This is the bones, not the product. What's wired up right now:

- **`server.js`** — Express server. Serves the landing page, accepts wishes at
  `POST /wish` (validates item + max price, computes the 10% fee), and stores
  them **in memory** (lost on restart).
- **`public/index.html`** — minimal landing page: wish field, max-price field,
  submit button.
- **`package.json`** — Express dependency, `npm start` / `npm run dev`.

### Run it

```bash
cd /home/atlas/projects/genie-in-a-lamp
npm install
npm start          # http://localhost:3000
```

`GET /wishes` lists submissions; `GET /health` is a liveness check.

## Roadmap (the full vision, not yet built)

These came with the original brief and are **not** implemented — placeholders only:

1. **Postgres** — replace the in-memory `wishes` array with a real schema
   (wishes, users, deposits, search-results). Add a `db/` layer + migrations.
2. **Stripe deposits** — collect a deposit on wish submission; capture the
   10% service fee on fulfillment, refund on no-find.
3. **Hunting engine** — background workers querying eBay (API), Craigslist
   (scrape/RSS), and other sources; match against the wish + price ceiling.
4. **Image → search** — upload an old photo, run vision AI to identify the
   item, turn it into a search query.
5. **Auth + accounts** — track a user's open wishes and their status.
6. **Notifications** — alert the user when the genie finds a match.

## Deploy

Ryan has a VPS/hosting account. It's a plain Node + Express app, so:
`npm install && npm start` behind a reverse proxy (nginx/caddy), or a process
manager (pm2/systemd). No build step.
