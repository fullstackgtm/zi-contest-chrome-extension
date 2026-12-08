# X Company Context

A Chrome extension for x.com that shows each author's company size and kind
next to their name, using ZoomInfo data. Advice from a 20-person startup, a
48,000-person enterprise and a demand-gen agency gets read differently. The
badge tells you which one you're reading before you read the post.

- **Badge** on every post: `Startup · 38`, `Enterprise · 48k`, `Startup · 24 · Agency`.
  Each size has its own color. The badge gets an outline when the company is at
  your stage, and a ★ when it's one of your past employers.
- **Side panel** (click a badge or the toolbar icon). It shows every fact with
  its source: X profile, ZoomInfo MCP plus the tool name, or computed. It also
  shows the chain from profile to company, and lets you look up the author's
  title on demand.
- **The wow moment:** pick your stage in the panel and turn on *Fade far-off
  companies*. Posts from companies at a very different scale fade out across the
  timeline, so the advice that's left is from people building something like
  your company.

## Run it

1. `chrome://extensions` → turn on Developer mode → **Load unpacked** → pick this folder.
2. Demo without x.com or credits: `npm run demo`, then open
   <http://localhost:8765/demo/index.html>. It's a fake timeline of fictional
   people, sized from `data/sample.js`.
3. Real x.com: open x.com and scroll. Authors are sized as they scroll into view.

Tests: `npm test` (Node 20+, no dependencies).

## Data sources

| Fact | Source |
| --- | --- |
| Name, bio, website, affiliation badge | The X profile (page DOM, hover cards, or X's own `UserByScreenName` call made with your logged-in session) |
| Company, employees, revenue, industry, HQ | ZoomInfo MCP company tool |
| Title, seniority (on click) | ZoomInfo MCP contact tool |
| Size tier, kind (Agency/Investor/Media/Operator), relevance | Computed in `src/classify.js` |
| Your stage, kind, past employers | You, in the panel |

**All ZoomInfo calls are in [`src/zoominfo.js`](src/zoominfo.js).** It talks
MCP over streamable HTTP (JSON-RPC 2.0) directly to
`https://mcp.zoominfo.com/mcp`, and its sample backend has the same interface.
Every result carries `provenance` (source, tool, arguments, time), and the panel
shows it.

### Going live: sign in with ZoomInfo

Click **Sign in with ZoomInfo** in the side panel. Chrome opens ZoomInfo's own
login (Okta/SSO) in a popup, and you approve access. The extension then calls
the MCP server as you, with your ZoomInfo permissions and credits. It never
sees your password. Sign out revokes the refresh token.

This follows the MCP authorization spec ([`src/oauth.js`](src/oauth.js)):

1. `/.well-known/oauth-protected-resource/mcp` → authorization server `https://mcp.zoominfo.com`
2. `/.well-known/oauth-authorization-server` → authorize, Okta token, register and revoke endpoints
3. Dynamic client registration with redirect URI
   `https://nkhcgofmjfbdmigpndeigbnkdmnljban.chromiumapp.org/zoominfo`. The
   `key` in `manifest.json` fixes the extension ID, so this URI is the same
   on every machine.
4. Authorization code with PKCE (S256) and `resource=https://mcp.zoominfo.com/mcp`,
   through `chrome.identity.launchWebAuthFlow`
5. Tokens are stored in `chrome.storage.local` and refreshed with
   `offline_access` before they expire. If the MCP server still returns 401,
   the token is refreshed once and the call is retried. An expired MCP session
   gets a new `initialize`.

**Blocker (checked 2026-12-07):** ZoomInfo's registration endpoint only
accepts client names on its approved-vendor list. It returns `Vendor with name
X Company Context was not found in approved vendors`, and the panel shows that
message. Two ways past it:

- ZoomInfo approves the vendor name `X Company Context` for dynamic registration, or
- ZoomInfo issues a client ID (and secret) for the redirect URI above: create an
  **MCP App** at developer.zoominfo.com with that Sign-in Redirect URI. Put the
  values in `config.local.json` in the extension folder (gitignored), or paste
  them in Settings → Advanced. Either way, sign-in skips registration:

  ```json
  { "oauthClient": { "id": "0oa…", "secret": "…" } }
  ```

Token calls drop the `Origin` header through a declarativeNetRequest session
rule (`originStripRule` in `src/oauth.js`). ZoomInfo's Okta treats any token
request with an Origin as a browser request and demands PKCE, but the code
from ZoomInfo's MCP login isn't bound to our challenge ("Browser requests to
the token endpoint must use Proof Key for Code Exchange"). We authenticate
with the client secret, so this is a confidential-client call either way. The
rule only matches the token and revoke URLs, and only this extension's own
requests (`tabIds: [-1]` plus the extension ID as initiator). Sending sign-in
straight to Okta instead gets past the PKCE check, but ZoomInfo then fails with
"verifyAndUpdateUserContextToken: create user session error".

Until then, Settings → Advanced → **Access token** takes a bearer token for
mcp.zoominfo.com, and it is used whenever you're not signed in.

Once you're connected, **List ZoomInfo tools** shows the live tool list. Tools used
(checked against the live server on 2026-12-07):

| Tool | Used for | Credits |
| --- | --- | --- |
| `search_companies` (by website or name, pageSize 5) | Name, headcount, revenue, HQ → the size badge | Free |
| `search_companies` (companyIdList + industryList) | Does this company come back under the agency, VC or media industries? → Agency / Investor / Media kind | Free |
| `search_contacts` (fullName) | When no company is found: the author as a person → their employer, if the profile backs it up | Free |
| `search_contacts` (fullName + companyId), on click | Their job title | Free |

Not used: `search_intent`, `search_scoops`, `enrich_company_signals`,
`account_research` and the audience tools. Those are candidates for a
"what is this company doing right now" line.

### Credits

Sample mode spends nothing. In live mode, badges use only free calls: the
company search, and the same search filtered to one company ID plus the
agency, VC and media industry IDs, which tells the kind without a paid
`enrich_companies`. Only the on-click role lookup (`enrich_contacts`) costs a
credit and counts against a budget of **10**; when it runs out the panel asks
you to allow 10 or 50 more. ZoomInfo allows 5 requests a second per user, so
calls are queued about 220 ms apart and a 429 waits and retries. Results are
cached for 7 days per company and per author. Each
author tries at most 2 company candidates, and title lookups only run when you
click.

## How an author gets resolved

**Profile data.** `src/page-hook.js` runs inside x.com and reads the
responses X's own app already downloads. Every timeline item carries the
author's bio, website, affiliation badge and verified-business flag. It makes
no requests of its own, and it doesn't depend on X's query ids or bundle names
(X moved from `main.*.js` to `x-web` assets in late 2026). For accounts that
weren't in any timeline, such as one mentioned in a bio, the content script
calls `UserByScreenName` with the query id it saw X use. Hover cards and
profile pages are a last fallback.

**Candidates** (`src/resolve.js`), ranked by confidence:

1. Affiliation badge → the affiliate account's website (97%), or its name (95%)
2. Verified business account (gold check): its own website (95%) and name (90%)
3. Website field, unless it's a link hub like linktr.ee, Substack or GitHub (80%)
4. Bio `@mention` after a role (`founder of @getsentry`) → that account's website
   (up to 87%), its display name, the handle, and the handle without brand
   wrappers (`getsentry` → `sentry`, `northwindhq` → `northwind`)
5. `Head of Growth at Acme Corp` (70%), employer in the display name
   (`Jane | Acme`, 60%), domain written in the bio (65%)
6. Past roles (`prev @bigco`) rank low (30%)

**On-device AI** (`src/llm.js`). When nothing above reaches 60%, or ZoomInfo
matches none of the rule-based guesses, Chrome's built-in model (Gemini Nano,
Prompt API) reads the whole profile, including linked accounts. It returns the
employer, the domain if it's shown somewhere, and whether the account is itself
a company. It runs locally: no key, no cost, and nothing leaves the machine. Its
guesses rank 35–65%, below every explicit signal. It needs Chrome 138+ and a
one-time model download (Settings → Download Chrome's on-device model), and
it can be turned off there.

**Matching in ZoomInfo** (`bestMatch` in `src/zoominfo.js`). The free
`search_companies` returns 5 results, and the extension picks the one that
fits. A domain candidate needs a result on the same domain. A name candidate
needs a similar name: case, punctuation and suffixes like Inc/Labs/HQ are
ignored, "Supermicro" matches "Super Micro Computer", and "Demand" doesn't
match "Demandbase". Live mode tries 3 candidates per author.

Names are weak evidence: ZoomInfo has a Malaysian "Atlan Holdings Berhad" and
a Bangladeshi "Raindrop eShop". So domains come first. The websites of linked
accounts (the affiliation badge's account, @mentioned accounts) are unwrapped
from t.co. A domain that spells a name we also found (atlan.com and "Atlan")
ranks above that name. A handle like `@raindrop_ai` adds the guess
raindrop.ai, which counts only if ZoomInfo has exactly that domain. A name
search that returns two different companies that both fit is marked
ambiguous, and is used only if no other candidate matches.

When a company was matched by name alone, the on-device model gets a second
job: name that company's website ("Sentry", mentioned as a developer tool →
sentry.io). If ZoomInfo has a company on exactly that domain and it's a
different company from the name match, the badge switches to it. A made-up
domain finds nothing and the name match stays. Answers are cached per name.

**Person fallback** (`src/people.js`). When nothing in the profile leads to a
ZoomInfo company, the author's display name ("Stephen Stilwell | GTM
Engineer" → "Stephen Stilwell") goes to the free `search_contacts`. A match
counts if the contact's company is named anywhere in the profile, or if
ZoomInfo has exactly one person by that name, their title shares a role word
with the bio, and the profile points to no other company. A profile clue for
a different company (usejog.com) vetoes the match.

Cached results carry a resolver version. They're redone when the logic
changes or when more profile data turns up than they were built from.

## Known limits

- Tool names and response shapes were checked against the real server, using one
  free searches and one 1-credit enrich. OAuth discovery and registration were
  checked against the live server too. A full sign-in, including the token
  exchange, hasn't run yet because the client isn't an approved vendor yet
  (see above).
- X's internal profile API (query id read from X's bundle, feature flags learned
  from its 400 response) is unofficial and can break. When it fails, profiles
  are still read from hover cards and profile pages, and the badge says
  `not found` until one is seen.
- OAuth tokens and the registered client secret live in `chrome.storage.local`.
  Other extensions can't read it, but it isn't encrypted on disk.
