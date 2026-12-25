<div align="center">

<img src="docs/images/logo.svg" width="128" alt="CreaNote logo">

# CreaNote

**Lay out your ideas, at home.**

A free and open source alternative to Milanote, for Mac: large boards for notes, images, tasks and sketches.<br>
**Claude can draw on your boards**, and **a simple link shows them to anyone, with nothing to install**.<br>
Your data stays on your Mac, and what you share is encrypted.

[**Download for Mac**](https://creanote-relais.lemonprog.workers.dev/CreaNote.dmg) · [Website](https://creanote-relais.lemonprog.workers.dev/en) · [Run your own server](docs/self-hosting.md) · [Français](README.fr.md)

[![AGPL-3.0 license](https://img.shields.io/badge/license-AGPL--3.0-0f6b5c)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/LemonProg/creanote?label=release&color=ff6f4e)](https://github.com/LemonProg/creanote/releases/latest)
![macOS 13.3 or later, Apple Silicon](https://img.shields.io/badge/macOS-13.3%2B%20Apple%20Silicon-1f262d)

<img src="docs/images/en/tableau.webp" alt="A CreaNote board: a brief, an image, a color palette, tasks, a budget and a comment">

</div>

## Contents

- [Why CreaNote](#why-creanote)
- [Claude in your boards](#claude-in-your-boards)
- [Share a link, nothing to install](#share-a-link-nothing-to-install)
- [Install](#install)
- [Everything you can do](#everything-you-can-do)
- [Work together](#work-together)
- [What is encrypted, and what is not](#what-is-encrypted-and-what-is-not)
- [Shared server or your own](#shared-server-or-your-own)
- [FAQ](#faq)
- [Under the hood](#under-the-hood)
- [Contributing](#contributing)
- [License](#license)

## Why CreaNote

- **Claude works in it with you.** Ask for a storyboard, a moodboard or a plan, and watch the cards appear on your board. [How it works](#claude-in-your-boards).
- **Show a board with a link.** Your client opens it in a browser: nothing to install, no account to create. [How it works](#share-a-link-nothing-to-install).
- **Your boards live with you.** They are saved on your Mac and work offline. No account, no email, no password.
- **Sharing is end-to-end encrypted.** The server passes along messages it cannot read. Only the people you invite have the key.
- **It is free, with no paid tier.** No card limit, no ads, no analytics.
- **It is light.** The engine is written in Rust, and the app uses the web engine already built into macOS.
- **It is open.** All the code is here, server included. Read it, change it, host your own server.

The app speaks English and French.

## Claude in your boards

CreaNote comes with its own MCP server, so [Claude](https://claude.ai/download) can do on them what you do by hand. It runs on your Mac, inside the app.

<img src="docs/images/en/storyboard.webp" alt="A four-shot storyboard drawn by Claude in CreaNote, with an Undo button">

Try asking:

- "Make me a six-shot storyboard for a sunrise scene."
- "Make a storyboard with the images in my Scouting folder."
- "Turn this brief into a board with a palette, a schedule and tasks."
- "Read my Atlas film board and tell me what is missing."

**What it can do.** Place your images and files, from the web or your Mac, without redrawing them; add text, links with previews, columns, dated tasks, tables, places, comments, colors, arrows and drawings; edit, arrange, move or copy cards; search, export, bring back an older version.

**What it does not do.** Share a board, invite someone, change your settings or its own access, empty the trash: that stays with you.

**You stay in control.** Claude can access nothing by default: you decide board by board, to read only or to edit. Everything it does shows up live and can be undone.

**To connect it**, click **Claude** at the top of CreaNote, then **Connect Claude**. It works with the Claude app and with Claude Code. You need a Claude account; CreaNote itself stays free.

What Claude reads in a board you allowed, text and images, is sent to Anthropic so it can answer.

## Share a link, nothing to install

Open a board, click **Share**, then **Create the link**, and send it. The other person sees your board in their browser, on a computer or a phone. **They install nothing and create no account.**

<img src="docs/images/en/page-web.webp" alt="A board opened in a browser through a web link, marked Read only">

- The page is **read-only**: they can look around, zoom and open sub-boards, but change nothing.
- It **follows your changes** while CreaNote is open on your Mac.
- It leaves out comments, names, the trash and what you have not sorted yet.
- It is encrypted: the server cannot read it. Anyone who has the link can.
- **Cut the link** whenever you want, and the page closes.

To edit a board together, live, see [Work together](#work-together).

## Install

You need a Mac with an Apple chip (M1 or later) and macOS 13.3 or later.

1. **[Download CreaNote](https://creanote-relais.lemonprog.workers.dev/CreaNote.dmg)**, open the file and drag CreaNote into Applications.
2. **Open CreaNote.** macOS blocks it, because it is not signed with Apple ($99 a year). Close the message.
3. **Allow it** in System Settings, Privacy & Security, then "Open Anyway". You only do this once.

After that, updates are offered when the app starts, and take one click. Each one is signed, and CreaNote refuses a file that has been altered.

## Everything you can do

### Lay out ideas

| | |
| --- | --- |
| **Notes** | Headings, bold, lists, links, code, colors |
| **Images, videos, audio, files** | Dragged from the Finder, with a first-page preview for PDFs |
| **Links** | With title and image; YouTube and Vimeo play in place |
| **Tasks** | Due dates, reminders, repeats, people |
| **Boards inside boards** | As many levels as you like |
| **Columns and lines** | To sort and connect |
| **Tables** | Real formulas, inside a card |
| **Documents** | For longer writing, next to the board |
| **Colors, sketches, places, comments** | An image gives you its palette in one click; places show on a map |

### Draw

Pen, eraser and shapes, right on the board, in a sketch or over an image.

### Find your way

- **⌘K** searches every board and also runs actions.
- **My tasks** gathers the tasks of all boards, late ones first.
- **Unsorted** holds what has no place yet.
- Favorites, minimap, templates, full-screen presentation, dark mode.

<img src="docs/images/en/taches.webp" width="720" alt="The task list, with late tasks first">

### Lose nothing

- **Versions**: every board you change keeps its earlier states. Name one to keep it forever.
- **Trash** and undo, including for what Claude did.
- **Automatic encrypted backup** to an external drive, with a recovery code to restore everything on another Mac.

### Export and show

- **Exports**: PDF, PNG, Word, Markdown, plain text, ZIP, and a `.creanote` archive holding a whole project. That archive is not encrypted.
- **Read-only web link**: [nothing to install](#share-a-link-nothing-to-install) for the people who open it.
- **Phone**: your boards in the browser of your iPhone or Android, after scanning a code on your Mac.

### Capture from the browser

An extension sends an image, a page, some text or a screenshot to CreaNote. It works with Chrome, Arc, Brave, Dia, Edge and Vivaldi, not with Safari or Firefox. CreaNote prepares it and shows you how to add it, in **Settings, Capture from the browser**. It talks straight to the app, without any server.

## Work together

This is for people who edit the board with you, so each of them needs CreaNote on a Mac. To simply show a board, [send a link](#share-a-link-nothing-to-install).

1. Open a board and click **Share**, turn on sharing, then **Copy the invitation**.
2. Send the message to the other person.
3. They install CreaNote and paste that message on their home board.

There is no account and no server to set up. You see changes and cursors live, and everyone can keep working offline: it all merges later. You can invite people as readers and remove someone at any time. A guest only sees the shared board and its sub-boards, never the rest.

Keep the invitation for the right people: it contains the project's key.

## What is encrypted, and what is not

| | |
| --- | --- |
| **A shared project** | Encrypted on your Mac before it leaves. Each project has its own key, which the server never has. |
| **A web link** | Encrypted too. The key is in the part of the link that browsers do not send. Anyone with the link can look. |
| **The automatic backup** | Encrypted. Only the recovery code opens it elsewhere. |
| **Boards on your Mac** | **Not encrypted by CreaNote.** Turn on FileVault in macOS settings to protect the disk. |
| **A `.creanote` archive, an export** | Not encrypted. |

Even though it cannot read anything, **the server sees** IP addresses, times, the size of exchanges and how many devices are connected to a share. Someone you remove keeps what they had already received.

CreaNote uses the internet for four things: asking whether an update exists (you can turn this off), syncing what you share, showing the links, videos and maps you add, and fetching an image from its address. The encryption has not been audited by a third party. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Shared server or your own

Everything is already set up on the **shared server**, free and open to all. In return, it has limits:

- 200 MB per shared project;
- 20 new shares per day and per connection;
- a share nobody opens for 6 months is erased from the server. It stays on the Macs, and goes back online when the person who created it opens CreaNote again;
- limited total space. If it is full, your boards keep working on your Mac, and syncing resumes as soon as there is room.

You do not use this server at all if you work alone, without a linked phone or a web link. See the [terms](https://creanote-relais.lemonprog.workers.dev/terms) and [privacy](https://creanote-relais.lemonprog.workers.dev/privacy) pages.

To depend on nobody, create **your own server** on a free Cloudflare account:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LemonProg/creanote/tree/main/relay)

The [step-by-step guide](docs/self-hosting.md) takes about ten minutes. Then paste the address in **Settings, Sharing server**.

## FAQ

**Can anyone see my boards?** No, except the people you invite and those who have a web link you created. The person running the server cannot read them.

**What if the server stops?** Your boards are on your Mac and keep working. You only lose live syncing, until you pick another server.

**What if I lose my Mac?** CreaNote has no account to recover everything from. Turn on the automatic backup and keep the recovery code somewhere else.

**Do I need Claude?** No. CreaNote works without it, and Claude is off until you connect it.

**Does my client need CreaNote?** No. A web link opens in any recent browser.

**Windows, Linux or Intel Macs?** Not for now.

**Can I import from Milanote?** No.

## Under the hood

| Part | Technology |
| --- | --- |
| Engine | Rust, [Loro](https://loro.dev) to merge changes, SQLite |
| App | [Tauri 2](https://tauri.app) |
| Interface | TypeScript, no framework |
| Phone and web links | The same engine, in WebAssembly |
| Server | Cloudflare Worker and Durable Objects |
| Encryption | XChaCha20-Poly1305, Ed25519, X25519, BLAKE3 |

    (cd ui && npm ci && node build.mjs)
    cd app && npm ci && npm run bundle

You need a Mac, Rust 1.92 and Node 22. Details are in the [developer guide](docs/developper.md) (in French, like the code).

## Contributing

Ideas, bug reports and code are welcome, in French or English. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0](LICENSE). You can use, change and redistribute CreaNote. If you offer a modified version, even only through a server, you must publish its code.

CreaNote is an independent project, not affiliated with Milanote or Anthropic.
