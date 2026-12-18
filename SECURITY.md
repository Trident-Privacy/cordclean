# Security & Privacy Policy

## Official Attribution & Distribution

**CordClean** is developed and maintained exclusively by **Trident Privacy**.
- **Organization:** Trident Privacy
- **Official Contact (Discord):** `Trident-Privacy`

Any browser-store listing, mirror, or rebranded fork not distributed directly by **Trident Privacy** is unauthorized and should not be trusted with your Discord session.

## Privacy Architecture

- **RAM-Only Token Storage:** Your Discord session token and client properties are held exclusively in `chrome.storage.session` (volatile memory). They are never written to `localStorage`, `indexedDB`, or `chrome.storage.local`, and are wiped immediately when you close the browser or click **Lock / Clear Token**.
- **Strict Content Security Policy (CSP):** Manifest V3 locks extension pages strictly to `https://discord.com` so the browser blocks any outbound request to third-party domains:
  ```
  default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src https://discord.com; object-src 'none'; base-uri 'none'; form-action 'none';
  ```
- **Zero Credential Persistence:** Passwords and 2FA / MFA codes entered for permanent account deletion are sent solely to `https://discord.com/api/v9` and cleared from DOM inputs and memory immediately after submission.
- **Zero External Assets or Telemetry:** CordClean uses 100% local vanilla HTML, CSS, and JavaScript with no analytics, trackers, or external CDNs.

## Permissions Explained

| Permission | Why It Is Needed |
| :--- | :--- |
| `webRequest` | Passively reads the `Authorization` and `X-Super-Properties` headers from your active `discord.com` tab into RAM (`chrome.storage.session`). |
| `storage` | Uses `chrome.storage.session` (RAM-only) to share the active session token between the background service worker and the CordClean extension tab. |
| `tabs` | Opens or focuses the CordClean tab and optionally reloads your Discord tab to assist with token detection. |
| `declarativeNetRequestWithHostAccess` | Sets standard `Origin` and `Referer` headers on extension requests to `https://discord.com/api/v9/*` so profile updates and account actions function reliably. |

Host access is restricted strictly to `https://discord.com/*`, `https://ptb.discord.com/*`, and `https://canary.discord.com/*`.

## Verify Release Integrity

Always verify your extracted files against the official `SHA256SUMS.txt` before loading the extension:

```bash
sha256sum -c SHA256SUMS.txt
```

Confirm that every listed file returns `OK`.

## Reporting Security Issues

If you discover a security or privacy issue in CordClean, please report it directly to **Trident Privacy** via Discord: **`Trident-Privacy`**.
