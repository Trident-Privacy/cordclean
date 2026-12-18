# CordClean

**Lightweight, privacy-first Discord cleaner for Brave & Chromium (Manifest V3).**  
Developed and maintained by **Trident Privacy**.

> **Official Contact (Discord):** `Trident-Privacy`  
> Do not install third-party re-uploads or browser-store clones. Always verify release files using `SHA256SUMS.txt`.

## Features

- **Mass Unfriend:** Filter relationships by Friends, Outgoing, Incoming, or Blocked and remove selected accounts in bulk with automatic rate-limit handling.
- **Mass Close DMs:** Close open Direct Messages and Group DMs in bulk, with optional silent leave (`?silent=true`).
- **Purge Messages:** Delete your own messages across any DM or server channel using either the Search API (fast) or a Full History Scan (thorough), with keyword, date range, and media/link filters.
- **Local Export:** Export any DM or server channel directly inside your browser to **JSON**, formula-safe **CSV**, or **Plain Text (`.txt`)**.
- **Profile Reset:** Remove your profile picture, rename your display name to `Deleted Account`, clear your bio and pronouns, and optionally reset server nicknames in one click.
- **Panic Delete:** Single-click full account cleanup that resets your profile, purges all server and DM messages, removes your reactions (standard and super reactions), unfriends everyone, leaves non-owned servers, and closes all DMs.
- **Panic Delete + Delete Account:** Runs the complete Panic Delete workflow and then submits permanent Discord account deletion using your password (with 2FA / MFA ticket support).
- **Pause, Resume & Stop:** Every bulk operation supports instant pause, resume, cancellation, and a consecutive-error safety brake.

## Privacy Guarantees

- **RAM-Only Token Handling:** Session tokens and client properties are kept exclusively in `chrome.storage.session`. Nothing is ever written to disk, and tokens are wiped automatically when you close your browser or click **Lock / Clear Token**.
- **Strict `discord.com`-Only CSP:** Locked down with `default-src 'none'` and `connect-src https://discord.com`. The browser blocks any outbound request to non-Discord domains.
- **Zero Trackers & Zero Bloat:** Written in 100% vanilla HTML, CSS, and JavaScript—no frameworks, no analytics, no telemetry, no external CDNs, and no heavy overlays injected into Discord.
- **Zero Credential Persistence:** Passwords and 2FA codes entered for account deletion are transmitted directly to `https://discord.com/api/v9` and cleared from DOM inputs immediately.

## Installation (Brave / Chromium)

1. Download the official **CordClean** release archive from **Trident Privacy** and verify its checksums (see below).
2. Extract the archive to a permanent folder on your computer.
3. Open `brave://extensions` (or `chrome://extensions` in other Chromium browsers) and enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the extracted `cordclean` folder.
5. Open `https://discord.com/app`, sign in, and click the **CordClean** icon in your browser toolbar.

## Verify Integrity

Before loading the extension, verify that none of the files have been tampered with:

```bash
sha256sum -c SHA256SUMS.txt
```

Every file should report `OK`.

## Rate Limits & Disclaimer

CordClean automatically respects Discord HTTP `429` `retry_after` responses and uses randomized pacing. For large cleanups, keep request delays at `1200ms–2000ms` or higher. Automating user-account actions through Discord's client API falls outside Discord's standard UI; use responsibly and only on your own account.

## Support & Contact

For questions, bug reports, or verification inquiries, contact **Trident Privacy** on Discord: **`Trident-Privacy`**.

## License

Copyright (c) 2026 **Trident Privacy**. All rights reserved.  
Source-visible for personal use and independent security review. Unauthorized redistribution, rebranding, or store re-uploads are prohibited. See [`LICENSE`](LICENSE) for full terms.
