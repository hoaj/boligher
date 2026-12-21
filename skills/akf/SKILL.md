---
name: akf
description: "Use when the user or a job wants AKF's available rental homes in Denmark (https://akf.as/boliglejemaal): address, postcode, city, building, type, rooms, size, monthly rent, move-in date, whether pets are allowed, coordinates, photo and link. Reserved and let homes are left out. Read only, no login."
---
<!-- version: 0.2.2 -->

# akf

- `bin/akf` (`bin/akf.exe` on Windows) in this skill's folder is a CLI for https://akf.as; below, `akf` means that path. Every command prints exactly one JSON document on stdout; progress goes to stderr.
- Write commands (marked in the table) print a dry run without `--confirm`. Show the user the dry run and get an explicit yes before rerunning with `--confirm`.
- A Task that spans several logins or sites is never one command: chain commands from each CLI skill.
- Session, network and input failures are handled here. Only Drift, bugs (a bot block that keeps happening is one), and missing Tasks go to the `boligher-feedback` skill.

## Commands

<!-- commands:start -->
| Command | Flags | Does |
|---|---|---|
| `akf home list` |  | AKF's available rental homes in Denmark (reserved and let homes left out): address, postcode, city, building, type, rooms, size, rent, move-in date, pets allowed, coordinates, photo and link |
<!-- commands:end -->

Built-ins: `help` (commands, flags, exit codes as JSON; `<command> --help` prints one command's flags), `check [--op <name>] [--writes]`, `doctor`, `version`, and `login` when the site needs one. Global flags: `--account <id>`, `--confirm`.

Run the command the user's question needs. There is no setup step; recover only on failure.

## When it fails

A failure is `{"error": {"kind", "message", "next", ...}}` with a fixed exit code. Do what `next` says:

| Exit / case | kind | Do |
|---|---|---|
| `bin/akf` missing | | Run `bash <this skill's folder>/install.sh` once (Git Bash on Windows), then retry |
| 1 | bug | Tell the user and offer to file it with `boligher-feedback`, passing the envelope. File only on a yes |
| 2 | input | Fix the flags (see `akf help`) |
| 2, error lists accounts | input | Ask the user which account, then pass `--account <id>` on this and later calls |
| 3 | drift | Stop. Offer to file it with `boligher-feedback`, passing the envelope. File only on a yes |
| 4 | session | Run `akf login`; the user signs in in the Chrome window; rerun the command (only skills with `login` exit 4) |
| 5 | network | Tell the user the site isn't responding, and stop |
| 5, error has `blocked` | network | Tell the user the site refused the request as automated traffic, and stop; do not retry to find out. Ask the user whether it happens every time; if so, offer a bug report with `boligher-feedback` (the site blocks the CLI). File only on a yes |
| 5, `blocked` is `sign-in-wall` | network | Tell the user the site showed its sign-in page instead, as it does to busy signed-out visitors, and stop; do not retry now or work around it. Try again in a few hours; offer a bug report only if it still happens after a day |
| The CLI can't do what the user asked | | Offer a feature request with `boligher-feedback` |
| The user asks whether it works, or a failure looks odd | | Run `akf check` and report what it prints |

On Drift the site has changed away from what the CLI understands. Stop the task there. Answer only from what the CLI returns: never work around Drift with `curl`, raw API calls or the browser, because that answer would rest on a response nobody has checked.

## When NOT to use

- Homes from other landlords, AKF's commercial leases, or reserved and let AKF homes: the skill lists only the homes akf.as/boliglejemaal shows as available.
- Anything the Commands table does not list: offer a feature request instead of improvising, except what the lines at the end of this list name, which the user always does on the site.
- Reading the list more often than about once an hour: one reading returns every AKF home.
<!-- never:start -->
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `POST /wp-json/*`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `POST /wp-admin/admin-post.php`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `POST /wp-login.php`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `POST /wp-comments-post.php`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `POST /xmlrpc.php`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `PUT /*`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `PATCH /*`; the user does it on the site.
- Applying for a home, booking a viewing, sending a contact form, signing up for alerts or changing anything on akf.as: the skill only reads the public list. The CLI never sends `DELETE /*`; the user does it on the site.
<!-- never:end -->
