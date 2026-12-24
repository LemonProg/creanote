# Run your own server

[Français](serveur.md)

The server passes changes between people who share a project, without being able to read them. It fits in Cloudflare's free plan, with no credit card. You do not need it if you work alone.

## Without a terminal

You need a GitHub account and a [Cloudflare](https://dash.cloudflare.com/sign-up) account, both free.

1. Click here: [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LemonProg/creanote/tree/main/relay)
2. Cloudflare copies the server to your GitHub account and shows a form. Two fields matter:
   - **CREATE_KEY**: make up a long password and keep it. This is your creation key.
   - **OPEN**: enter `0` so that only you and your guests can use the server.
3. Start the deployment, then copy the address shown. It ends with `workers.dev`.
4. In CreaNote, open **Settings, Sharing server**, then paste the address and the key.

Your guests have nothing to set up: the invitation contains the address, and they do not need the key.

## With a terminal

You need Node.js 22.

    git clone https://github.com/LemonProg/creanote
    cd creanote/relay
    npm install
    npx wrangler login

Set `"OPEN": "0"` in `wrangler.jsonc`, then:

    npm run deploy
    npx wrangler secret put CREATE_KEY

`npm run deploy` also downloads the phone version and the web link page from the latest CreaNote release.

## Settings

| Setting | Effect |
| --- | --- |
| `CREATE_KEY` | Your shares have no size limit, and you can close any share on the server. |
| `OPEN` | `0`: the key is needed to create a share. `1`: anyone can, within the limits below. |
| `ROOM_MB`, `TOTAL_MB` | Space per share and overall, for shares created without the key. |
| `NEW_PER_DAY` | New shares per day and per connection, without the key. |
| `SLEEP_DAYS` | Days without a visit before a share created without the key is erased. |

For the "Report" button on web pages, write your email address in `public/contact.txt`.

## What the free plan allows

As of 24 December 2026: 5 GB in total, 100,000 requests and 100,000 writes per day. Beyond that, sharing stops until the next day (midnight UTC) and nothing is billed. Boards remain usable on each Mac. See [Cloudflare's pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Updating

The server does not update itself. With a terminal: `git pull`, then `npm install && npm run deploy`. With the button, replace the files in your GitHub copy with those of the `relay` folder: Cloudflare deploys it again. Update the server before the app.

## Switching servers

The change applies to **new** shares. Existing ones stay where they were created. To move one, stop sharing and share the board again.
