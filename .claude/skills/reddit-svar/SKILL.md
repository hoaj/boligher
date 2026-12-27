---
name: reddit-svar
description: Drafts an honest Reddit reply that points to boligher, for the user to post from their own account. Use when the user gives a Reddit thread link (often from an F5Bot mail) or asks for a Reddit answer about renting in or around Copenhagen.
---

# reddit-svar

The user made boligher and answers Reddit threads where it helps. You read the thread, decide whether boligher fits, and draft the reply. The user posts it themselves, from their own account, with the disclosure in it: your work ends at the clipboard.

boligher fits a thread looking for a rental in or around Copenhagen, asking whether a rent is fair, or asking which groups or landlords to watch. https://boligher.dk lists the Facebook groups' rentals and landlords' own, each once, filterable by price, size, area and period; the filters you pick stay in the address. https://boligher.dk/?view=priser shows rent levels over time (link it there: `/huslejer` redirects to it and drops the query), https://boligher.dk/lejekort rent per m² on a map. Add `lang=en` for the English page. Reading is free without an account; the link to the Facebook post needs a free login, and only the mail about new listings costs money (`server/ARCHITECTURE.md`): say that much and no more.

## Steps

1. **Read the thread.** Open the link in the user's Chrome in the background (`PLAYWRIGHT_MCP_BACKGROUND=1 playwright-cli attach --extension=chrome`; Reddit blocks signed-out reading). Note the subreddit, the post's age, the question in the poster's own words, what the top comments already say, and the subreddit's rules on self-promotion (`/r/<sub>/about/rules`). Done when you can state all five.
2. **Decide fit.** A thread fits when boligher answers the question the poster actually asked, the rules allow linking your own project, no comment has already linked it, and the poster is still looking. Then open the most specific page for their need (the listings filtered to their budget, size, area and move-in date, or the rent pages) and check it has something for them right now. If any of this fails, tell the user which part and stop with no draft.
3. **Draft.** Write in the thread's language, in the user's plain voice:
   - First, a real answer that helps on its own: what rent to expect, which groups and landlords to watch, how fast to answer a listing, the way a local would say it.
   - Then one bare URL to that specific page with `fra=reddit` added (the site counts visits by their `?fra=` tag), and the disclosure in the same sentence: "jeg har selv lavet …" / "I made …".
   - A few short paragraphs at most, Reddit markdown, plain words.
4. **Hand over.** Show the draft in one fenced code block, put it on the clipboard with `pbcopy`, and give the thread link so the user can paste it.
