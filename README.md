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

### Going live

Settings → Data source **ZoomInfo MCP** → paste an access token → **List
ZoomInfo tools**. Tools used (checked against the live server on 2026-12-07):

| Tool | Used for | Credits |
| --- | --- | --- |
| `search_companies` (by website or name, pageSize 1) | Name, headcount, revenue, HQ → the size badge | Free |
| `enrich_companies` (by companyId) | Industries → Agency / Investor / Media kind | 1 per company not under management |
| `enrich_contacts` (fullName + companyId), on click | Title, management level | 1 |

Not used: `search_intent`, `search_scoops`, `enrich_company_signals`,
`account_research` and the audience tools. Those are candidates for a
"what is this company doing right now" line.

### Credits

Sample mode spends nothing. In live mode, sizing uses the free search, so
badges never stop. Only credit-bearing calls count against a budget of **10**.
When it runs out, badges keep their size but skip the industry enrich, and the
panel asks you to allow 10 or 50 more. Results are cached for 7 days per company and per author. Each
author tries at most 2 company candidates, and title lookups only run when you
click.

## How an author gets resolved

`src/resolve.js` ranks company candidates from the profile:

1. X affiliation badge (95%)
2. Website field, unless it's a link hub like linktr.ee, Substack or GitHub (80%)
3. `CEO @acme` in the bio (75%), or `Head of Growth at Acme Corp` (70%)
4. A domain written in the bio (65%)
5. Past roles (`prev @bigco`) rank low (30%)

Candidates are tried in that order until ZoomInfo returns a company. A profile
with none of these gets a `no company` badge. Searching the web for anonymous
accounts isn't built yet; matches would be weak, so they'd need their own low-confidence tier.

## Known limits

- Tool names and response shapes were checked against the real server, using one
  free search and one 1-credit enrich. The extension's own live connection
  has not run yet: it needs an OAuth access token for mcp.zoominfo.com.
- X's internal profile API (query id read from X's bundle, feature flags learned
  from its 400 response) is unofficial and can break. When it fails, profiles
  are still read from hover cards and profile pages, and the badge says
  `not found` until one is seen.
- The token is stored in `chrome.storage.local`. There's no OAuth sign-in flow yet.
