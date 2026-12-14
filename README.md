# LinkedX

LinkedX is a Chrome extension that adds job titles, company details, and ideal customer profile (ICP) filters to X. It uses ZoomInfo MCP for company and people searches. X still handles posts, replies, bookmarks, and messages.

## Try the sample in one minute

Open `dist/LinkedX-demo.html` directly after building or use the supplied standalone demo. It contains fictional profiles, works offline, and resets on reload. No installation or account is required.

1. Select **My ICP** in the top bar, then **Founders**.
2. Under **Employees**, enter `10` for the minimum and `100` for the maximum. The preview should show **2 matches among 7 authors**.
3. Select **Preview** to compare Maya and Priya with the authors who don’t qualify. One account has no confirmed employer. Choose **Save profile**, then **Show matching posts**.
4. Select the **Founders** checkmark beside Maya to inspect her role and company size. Open **Northwind Analytics** and choose **Review** next to **Company details**. Select **Cancel**, then **View** next to **Leadership** to find the co-founder.
5. Close the drawer and choose **Show all posts**. Your profile still highlights matching authors.

All sample reports and prices are simulated. The sample never posts to X, calls ZoomInfo, or spends credits.

## Install and connect

1. Extract the extension ZIP, or use the project directory containing `manifest.json`. Chrome runs the extension from source without a build step.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select that directory. If it's already installed, use **Reload** and refresh existing X tabs after saving any drafts.
3. Open the LinkedX side panel from the extension icon. Choose **Sign in with ZoomInfo** and complete ZoomInfo's sign-in prompt. The professional feed is on by default.
4. Visit your X home timeline. Select a job title or company to inspect a result. Use **People** to find an author you've already seen in this tab. The Chrome side panel also lets you filter **Recent authors** by ICP or company size across X tabs.

Live access requires an eligible ZoomInfo account and an approved OAuth client for this extension's redirect URI. The release ZIP excludes local credentials. Existing configured installations keep their client and sign-in flow.

### If ZoomInfo requests an approved client

Open **Settings → Advanced connection settings** in the side panel. Use the displayed **Redirect URI** for your integration. Enter the client ID issued for that redirect URI and the secret if required, select **Save connection**, then sign in again. A client name alone works only when ZoomInfo allows registration for that name.

For an unpacked development install, you can instead create a private `config.local.json` beside the manifest. Enter the actual credentials only on your own machine. Omit `secret` for an approved public client.

```json
{
  "oauthClient": {
    "id": "your-issued-client-id",
    "secret": "your-issued-client-secret"
  }
}
```

The worker uses the saved client ID first, then the local file, then a matching registered client or dynamic registration. It uses the authorization code flow with PKCE and refreshes the session when possible. The optional access token field is a fallback for signed-out development installs. Keep credentials out of source control, screenshots, and shared archives.

## Use LinkedX on X

| Control | What it does |
| --- | --- |
| **My ICP** | Create, edit, enable, or disable profiles. Start from a template or define your own. **Preview** explains matches, missing details, and failed criteria before you save. |
| **All posts** | Keep the full timeline and highlight authors who match an active profile. |
| **ICP matches** | Show posts from matching authors. The toolbar counts posts in the loaded timeline. My ICP counts distinct authors seen in this tab. |
| **My stage** | Find companies of a similar size and optional business type. Set your stage separately from your ICP. |
| **Saved people** | Show posts by authors saved locally in this browser. Manage the list under **People → Saved**. |
| **More** | Filter by your past employers or by authors with known titles. Narrow screens combine filters in one menu. |
| **People** | Search authors, companies, matches, and saved people by name, handle, role, industry, or location. |
| **Hiring** | Search X for posts about hiring. Results are ordinary X posts. |
| **Feed on** | Return to X with compact company badges. Use **Turn on LinkedX** or the side-panel switch to restore the full feed. |
| **Pause lookups** | Stop automatic searches and restore all posts while keeping the account connected. |

Filters apply to timelines, searches, and lists. Individual conversations and profile pages keep their context. If 24 posts in a row are skipped, LinkedX pauses so the timeline won't keep loading on its own. Continue checking or return to **All posts**.

### How to read a match

Every field you set must match. Comma-separated terms in a field are alternatives. An author can match any enabled profile. Headcount and annual revenue ranges include both endpoints. Enter revenue in millions of US dollars. The location field matches the company headquarters. Use `CA` for California and `Canada` for the country.

The stage ranges are 1–9 employees, Startup (10–199), Mid-market (200–1,999), and Enterprise (2,000+). The ranges use employee counts as a proxy for stage. Business type can be inferred from industry or description.

**Possible employer** marks weak or conflicting evidence. Open the result to see why. Uncertain employers and missing required fields do not qualify for ICP matches. People using aliases or sharing very little profile information may have no result at all. A match is an inference, and ZoomInfo records can be incomplete or out of date.

## Research and credits

LinkedX discovers available tools through `tools/list`. Automatic lookups use `search_companies` and `search_contacts` when treated as free. An explicit tool price overrides the defaults. A failed access check keeps posts visible. **Check again** retries discovery.

Open a company to see the reports that support lookup by that company's ID. Depending on access, these can include company details, leadership, news, intent, and growth signals. **View** opens a free report. **Review** shows the cost or states that the price is unknown. A paid or unpriced request needs confirmation. LinkedX checks the current price again before running a report and asks for a fresh review if the cost changes. Reopening a fresh cached report reuses it.

The browser starts with a limit of ten potentially billable research requests. The **Research allowance** counts attempts, including requests that fail after approval. ZoomInfo maintains the actual credit balance. LinkedX never buys credits.

## Data and limitations

- The extension reads profile details X loads for posts, hover cards, and profile pages. It can request missing X profiles using the current X session and expand `t.co` links. X markup and response formats can change.
- The resolver considers affiliation, current bio, profile website, business accounts, and linked organizations. It checks domains and company names, rejects conflicting domains, and compares person names and employer evidence before displaying a title. On-device AI can suggest an employer when Chrome's local model is available. Disable it under **Settings**.
- ZoomInfo receives search terms such as employer names, website domains, person names, and company IDs. LinkedX doesn't request contact enrichment or send leads to a CRM.
- Chrome local storage holds preferences, sign-in state, ICPs, saved people, and cached results. Author and company lookups can be reused for seven days and reports for 24 hours. **Clear lookup cache** removes lookup results and reports while keeping sign-in, saved people, and ICPs. **Sign out** also clears the connection. Changing accounts or clearing results hides previously saved company details until a fresh lookup. Remove saved people separately.
- The release includes no analytics service or remote application backend. Changes to X and ZoomInfo can affect coverage. Test with a real account before relying on any particular title or employer.

## Develop and verify

Tested with Node.js 26, npm, and Python 3. The extension and sample use plain JavaScript. Development dependencies provide DOM fixtures, accessibility checks, and the offline bundler.

```sh
npm ci
npm run verify
```

`npm run verify` runs the tests, checks rendered states with the pinned Impeccable CLI, then builds both deliverables. The first design check may download the CLI from npm. Test fixtures use simulated browser APIs and ZoomInfo responses. The integration test runs the worker, feed, and side panel together from compact mode through ICP setup, filtering, pausing, and resuming.

| Command | Result |
| --- | --- |
| `npm test` | Matching, settings, auth, cost controls, feed, panel, accessibility, and offline demo tests |
| `npm run check:design` | Scan rendered extension states using fictional data |
| `npm run build` | Generate `dist/LinkedX-demo.html` and `dist/LinkedX-0.3.0.zip` |
| `npm run demo:preview` | Run local fixtures at `http://127.0.0.1:8793/demo/`, `/demo/offline/`, `/demo/research/` and `/panel/`. Use `/panel/#setup` for a signed-out panel. |
| `npm run demo` | Serve `http://127.0.0.1:8765/demo/` for an installed extension using fictional profile lookups |

The ZIP uses an explicit file list and checks runtime references. Share that archive instead of zipping the workspace. For fixture previews, use an environment without the unpacked extension to avoid double injection.
