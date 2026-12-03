# Group accounts dashboard

Consolidated accounts and a dashboard across many Xero organisations (built for 18, GBP).
No dependencies to install. You only need [Node.js](https://nodejs.org) 20 or newer.

## Try it first (demo data)

    node server.js --demo        (or double-click "Start demo")

Open http://localhost:3000. You get 18 fictional companies, including two deliberate
intercompany differences (£1,250 and £18) so you can see how problems are flagged.

## Use your own Xero data

1. Go to https://developer.xero.com/app/manage and create an app of type **Web app**.
2. Set the redirect URI to `http://localhost:3000/auth/callback`.
3. Copy `.env.example` to `.env` and fill in `XERO_CLIENT_ID` and `XERO_CLIENT_SECRET`.
   If Xero reports `invalid_scope`, change `XERO_SCOPES` as described in that file.
4. Start the app (`node server.js`, or double-click "Start dashboard"), open **Connect and sync**,
   choose **Connect to Xero**, sign in with a user who can see all 18 organisations, and tick them all.
5. Choose **Sync all organisations**. It reads 13 month-end trial balances per organisation.
6. Check **Entities** (mark the parent) and **Account mapping**, then read the Overview.

Xero limits an uncertified app to 25 connected organisations, and each organisation can have at most
2 uncertified apps connected.

## How consolidation works

- Source: each organisation's month-end **trial balance** plus its chart of accounts, so every figure traces to Xero.
- All companies are treated the same; the only setting is the share the group owns (100% or 50%). Share capital of
  companies that hold no investments is cancelled against the holding company's investment account.
- Every account is mapped onto one group chart (`src/groups.js`). Order of precedence: your manual
  override, then a rule (by account name), then the default for the Xero account type.
- Intercompany receivables/payables, intercompany revenue/expenses and investment in subsidiaries against
  subsidiary share capital are eliminated.
- Whatever does **not** cancel is not hidden: it stays as a visible difference line and is flagged on the Overview.
- Every entity's trial balance must sum to zero, and the consolidated one too; if not, an error is shown.

Run `npm test` to run the engine checks (13 checks on the demo data and the Xero parser).

## Known limits (be aware before relying on it for statutory accounts)

- **Not yet tested against live Xero.** The Xero trial balance parsing follows Xero's documented response shape and is
  unit-tested on that shape, but the first real sync may need small adjustments.
- Single currency: entities not in GBP are flagged, not converted.
- Ownership can be set to 100% or 50% per entity. Partly owned companies are consolidated in full, with the
  minority share shown as non-controlling interests (at book value). That is right for companies you control; a 50%
  joint venture or associate you do not control needs the equity method, which is not built. No goodwill or
  fair-value adjustments; an acquisition difference shows up as a difference line.
- Intercompany matching is by account, not by counterparty. Give each counterparty its own intercompany account in Xero for pair-by-pair checking.
- Year-to-date profit and loss assumes aligned financial year ends (a warning is shown if they differ).
- This is a management-reporting tool. Have an accountant review before using it for filed accounts.

## Where things are

    server.js        small web server and API
    src/consolidate  the consolidation engine
    src/groups.js    the group chart of accounts and mapping defaults
    src/xero.js      Xero sign-in and sync
    public/          the pages
    data/            your synced data, mappings and Xero tokens (never share or commit this folder)

## Putting it on your desktop

- **Windows/Mac, simplest:** double-click the start file, then in Chrome or Edge open the site and choose
  *Install* (the icon in the address bar, or menu → *Cast, save and share* → *Install page as app*). You get a desktop icon
  that opens it in its own window.
- The app only listens on your own computer. If you later host it for others, set `APP_PASSWORD` in `.env`
  and put it behind HTTPS.


## Elimination matrix and counterparties

The **Elimination matrix** page puts every company down the side and across the top. Each cell is what the row company's books say about the column company (loans on the Balances view, charges and fees on the Income view). Positive means the row company is owed money, negative means it owes. A matched pair mirrors, so a cell and its opposite add up to nothing; the last column, "Left after matching pairs", should be 0 for every company.

Which company sits on the other side of an intercompany account is read from the account name (for example "Intercompany loan - Harbourside Retail"). Where the name does not say, or names two companies, the account shows as "Not assigned". Set it by hand on **Account mapping** using the Counterparty column (choose a company, or "Outside the group"). Use the filter "Intercompany, no counterparty yet" to find them. Investments in subsidiaries and subsidiary share capital are handled separately and are not in the matrix.

## Group recharge

The **Group recharge** page spreads a cost one company paid across the group in proportion to profit (by default the 8 largest wholly owned companies, rounded to £100). It prepares one balanced manual journal for each company and lets you download each as a CSV in Xero's manual journal import layout. It does not post to Xero. Intercompany accounts are found by name, the same way the elimination matrix finds them; if a company has no account for another, the page asks you to pick one.

## Posting journals to Xero

On Connect and sync, choose **Allow posting to Xero** and tick your organisations again. This adds the `accounting.manualjournals` permission (override the name with `XERO_POSTING_SCOPE` if Xero gives your app a different one). The Group recharge page can then post its journals straight into each company, as final or as drafts, with the date you set on the page. Each journal carries an idempotency key and every attempt is logged in `data/post-log.json`, so retrying never posts the same journal twice. A posted journal cannot be edited in Xero, only reversed.

## Property labels and rules

The profit and loss uses property wording: **Rental income**, **Property expenses** (what was cost of sales), and intercompany income. Accounts named repairs, light/heat or tenancy go to Property expenses by a default rule (Account mapping, Rules). If you had saved your own rules, an update adds new default rules after yours without changing them. Lines in the profit and loss and balance sheet can be opened with the arrows to see the accounts behind them.

## Property expenses in categories

Opening Property expenses shows categories: insurance, repairs and maintenance (R&M goes here too), legal, council tax, management fees, utilities, ground rent, lettings fees, licences, cleaning, and Other for anything else. Each opens to its accounts. The categories come from words in the account name (`PREMISES_CATEGORIES` in `src/groups.js`). Clicking a company's Property expenses figure opens an analysis of just that company underneath the table.

Choosing 100% owned or 50% owned on the profit and loss drops the group column and shows a Total of the companies on screen. Part owned companies are then shown at their ownership share of every line, with no non-controlling interest rows.

Finance costs (mortgage costs, arrangement fees, bank charges, broker fees) go to Interest and finance costs through a default rule. A rule can no longer turn an income or expense account into a balance sheet line.

## Profit and loss views (0.11.0)

- **Show** picks all companies, only the 100% owned, only the 50% owned, or one single company.
- **Part owned companies count at their share of income and expenses on every profit and loss figure** (reporting period, month on month, year on year, overview figures and the trend chart). The balance sheet still carries the non-controlling interest. Dealings with a part owned company are only half eliminated: the group's outside share stays in the intercompany lines, and the "difference" line still shows only the true mismatch.
- **Month on month** headings use month names (Nov 2025); click a month to open its entities.
- **Year on year** compares the chosen period with the same period twelve months earlier, with change in pounds and per cent. It needs the earlier year synced: set `SYNC_MONTHS=36` (or more) in `.env` and run a sync. The demo now holds 25 months.

## Fixed assets by building (0.12.0)

On the balance sheet, Fixed assets opens to one line per building, and each building opens to its nominal accounts (cost, accumulated depreciation, additions and so on). The building name is what is left of the Xero account name once generic words (freehold, property, cost, accumulated depreciation, additions...) are taken out, so "Freehold property - 48 Montague Street - Cost" and "48 Montague Street accumulated depreciation" both land under "48 Montague Street". The same building in more than one company is combined. Accounts that do not look like buildings (for example "Plant and equipment") stay as their own line. If a building is split wrongly, rename the Xero accounts so the building name matches exactly.

## Rent collection fees (0.13.0)

The Rent collection page lists the JVs and other entities we manage, each with its current fee and new rent collection rate (first set from your table). Each is matched to its company in the group by name, or you choose the company from the list. For the chosen period it shows the company's rental income, the fee at the current rate, the fee at the new rate and the difference. Rates are saved in `data/rentfees.json`. Nothing is posted to Xero from this page yet.

Update 0.14.0: the page is now one month at a time (Month selector). Columns: Target fee % (read only), New rate %, Rental income, Fees collected (the management fees each company paid in Xero that month, from the "Management fees" property expense category or any operating expense named management/managing agent), Receivable (collected × target % ÷ new rate %), Florin charges, Westchester charges and Balance (receivable − collected − Florin − Westchester). Florin and Westchester charges are saved per month.

## Transactions (0.15.0)

The Transactions page holds every invoice, bill, credit note, bank payment and receipt, payment and manual journal, with its lines, for every company, kept in `data/transactions/`.

1. On **Connect and sync** click **Allow reading transactions** (Xero asks you to approve extra read permissions: invoices, bank transactions, payments and manual journals). Scopes can be changed with `XERO_TX_SCOPES` in `.env` if Xero names them differently for your app.
2. On **Transactions** click **Read new transactions from Xero**. The first read goes back 12 months (`TX_MONTHS` in `.env` changes that). Every later read only asks Xero for what changed since, so history keeps building going forward and nothing older is lost. Each kind is read separately, so one refused permission is reported without stopping the rest.
3. Filter by company, type, dates, text, account and amount, open a transaction to see its lines, and download the filtered list as CSV.

Money in is positive and money out negative. Xero's own system journals (depreciation and similar) are not read.

### Letting Claude look at the transactions

`mcp/transactions-mcp.js` is a read-only connector over the stored transactions (it never contacts Xero). In Claude Desktop add this to `claude_desktop_config.json` (use the real folder path; on Windows use double backslashes):

```json
{ "mcpServers": { "group-transactions": { "command": "node", "args": ["/full/path/to/group-consolidation/mcp/transactions-mcp.js"], "env": { "DATA_DIR": "/full/path/to/group-consolidation/data" } } } }
```

Restart Claude Desktop, then ask things like "what did Blockhurst pay in repairs last quarter?" Claude can list companies, search transactions (with lines) and total them by account, company, month, contact or type.

Update 0.16.0 (rent collection): Westchester charges now come from the Westchester company's sales invoices and credit notes (before VAT, dated in the month, read on the Transactions page; the company is found by "westchester" in its Xero name). Each invoice goes on the row whose managed name, match text or matched company name appears in the invoice's customer name. Invoices that cannot be matched are listed under the table with a dropdown, and your choice is remembered. Click Rental income, Fees collected or Westchester charges to drill into the transactions behind the figure. Until Westchester's transactions are read, the Westchester column stays typed in by hand.

Update 0.17.0: drill-in on the profit and loss (reporting period, month on month and year on year) and the balance sheet. Click any figure that has accounts behind it (a line, a category or an account, for one company, a total or the whole group) to see the transactions that make it up, with a total. On the balance sheet pick how far back to look (this month, 3 months, 12 months, everything read). This uses the transactions read on the Transactions page. Rent collection: the managed company column is now fixed text (Gary Bloch and David Cass is shown as 48 Montague); use Add a company to add another.

Update 0.18.0: on the profit and loss, the Reporting period and Year on year views have a "Single month" selector that lists the synced months by name (for example Aug 2026). Choosing one reports just that month; choosing a reporting period again clears it.

## Profit and loss, Xero style (0.19.0)

One report with three choices, as in Xero:

- **Reporting period:** Month, Quarter, Year (12 months), Year to date, Current financial year, Last financial year or Custom (from and to month). Pick the month it ends on (or the From and To months for Custom). The financial year ends on 31 March unless you change "Year end" on the page (saved for all reports).
- **Companies to include:** all (consolidated), 100% owned, JVs (50% owned) or Choose companies (tick any).
- **Comparison periods:** 0 to 11 earlier periods of the same length shown beside the current one (months, quarters, years, or the same part of earlier financial years).

"Columns: Companies" shows the chosen period split into a column per company instead, with the property expenses breakdown per company. The old Reporting period, Month on month and Year on year tabs are replaced by these choices (month on month is Month with comparison periods). Earlier periods only show if enough months are synced (set `SYNC_MONTHS` in `.env`). A period can be at most 24 months long.

## Balance sheet, Xero style (0.20.0)

The balance sheet has the same layout: **Reporting period** (month end, quarter end, the same date each year, or last financial year end) with the date it is at, **Companies to include** (all, 100% owned, JVs, or choose companies) and **Comparison periods** (0 to 11 earlier dates). "Columns: Companies" shows one date split into a column per company. The year end (31 March by default) is shared with the profit and loss. Fixed assets by building, the building rules, arrows and drill-in all work as before.

## Eliminations and reconciliation (0.21.0)

On both the profit and loss and the balance sheet, **Columns: Eliminations** shows the chosen period or date as Entities added together, Eliminations and Consolidated, with a **Reconciliation of eliminations** table underneath: each intercompany pair (receivables against payables, income against expenses, investment against owned share capital) with what was added up, what was eliminated, what is left, and whether the two sides agree within your tolerance. Anything that does not agree stays on the report as its own difference line. Company-by-company detail is on the Elimination matrix.

Update 0.21.1: the profit and loss and balance sheet no longer have the Year end, Period end or Show figures in (£ / £000) selectors, because each report has its own period choices and shows whole pounds. The financial year end stays at 31 March (change it with the `fyEndMonth` setting if ever needed). Other pages keep their Period end and units selectors.

## 0.21.2 — Companies to include
On the Profit and loss and Balance sheet, **Companies to include** now opens a list straight from the options row, floating over the page instead of pushing the report down. It has the three presets (All companies, 100% owned only, Joint ventures), Select all / Clear, and a tick box for every company. The report updates as you tick; click outside or press Esc to close.

## 0.21.3 — Management fees
The **Rent collection** page is now called **Management fees**. Its drill-ins now use exactly the accounts the figure above is built from, ignore draft, voided and deleted items, show fees and income as positive amounts, and end with the figure in the table and the difference, with a note of likely causes if they do not agree.

## 0.21.4
The Period end selector at the top right is gone from every page. Pages that used it (Overview, Entities, Elimination matrix, Account mapping, Group recharge) now use the latest synced month; Profit and loss, Balance sheet and Management fees have their own period controls.

## 0.21.5
Dates on the Transactions page, the drill-ins and the CSV download are now written day/month/year (31/03/2026).

## 0.21.6 — Fees collected from Timberfield's invoices
On the Management fees page, **Fees collected** now comes from the sales invoices and credit notes in the Timberfield Xero organisation (any organisation read on the Transactions page whose name contains "timberfield"), before VAT, dated in the month, matched to each managed company by customer name (the same matching and "Belongs to" list as Westchester). Until Timberfield has been read, it falls back to the trial balance as before.

Each company's figure is cross-checked, and the **Check** column shows ✓ or ✗. Click it, or the figure, to see:
1. the Timberfield invoices behind the figure;
2. each invoice paired with the bill from Timberfield in the company's own Xero records (by invoice number, otherwise by amount), with differences, invoices that have no bill and bills that have no invoice;
3. the company's own trial balance (management fee accounts) against its bills, and Timberfield's trial balance against all its invoices, account by account. The Timberfield trial balance check needs Timberfield to be one of the synced organisations.

## 0.21.7
Fees collected counts only Timberfield invoice and credit note lines whose description contains "rent collection" (before VAT), where the customer is the JV. Timberfield's other invoice lines are left out of the figure but still included in the Timberfield trial balance check.

## 0.21.8
Timberfield charges its fee by raising a credit note in the JV's name against the rent it owes the landlord company, so Fees collected now reads **credit notes** only (a sales credit note or a bill credit note in Timberfield's books), lines whose description contains "rent collection", shown as positive fees. Invoices are no longer counted.

## 0.21.9
The "Show figures in £ / £000" option is gone from every page; figures are always whole pounds.

## 0.21.10 — Ask about these figures
The Management fees page has an **Ask about these figures** box at the bottom. Type an instruction (or use Flag anomalies, Compare with recent months, Explain the differences) and Claude answers from the page figures for the selected month and the six before it, including. It needs an Anthropic API key: set ANTHROPIC_API_KEY before starting the server, or save one in the box (kept in data/ai.json). The figures are sent to Anthropic to answer. Nothing is changed in Xero or in the dashboard.

## 0.21.11
The Fees collected check is now only the two ledgers: each Timberfield credit note against the matching bill in the managed company's own Xero records (by number, otherwise by amount). The trial balance comparisons have been removed from the check, the panel and the Ask box.

## 0.21.12
A bill in the landlord company can have several lines. The check now looks inside the bill: it uses the line whose description says "rent collection", otherwise the smallest set of lines that adds up to the credit note, and shows that line with the bill total beneath it. Bills with no credit note show only their fee line(s).

## 0.22.0 — Management fees page
- The **Check** and **Rental income** columns are gone. **Rent collected** replaces rental income: it is what was actually paid in the month on the company's rent invoices (payments received in the company's own Xero records, against sales invoices coded to revenue accounts; if an invoice has other lines too the payment is split in proportion; bank receipts coded straight to revenue accounts count as well). Click it to see each payment.
- **Fees collected per new rate** (the Timberfield "rent collection" credit notes) and **Receivable per target rate** (collected × target % ÷ new rate %) are relabelled.
- 48 Montague is matched to the company, and to Timberfield's credit note contact, "Gary Bloch and David Cass". A company whose name is exactly another row's name now belongs to that row only.
- A fold-out under the table lists the Timberfield documents in the month that were **not counted** (credit notes with no "rent collection" line, or invoices) with the reason, so a company whose fees are missing can be found there.

## 0.22.1
On the Management fees page the Westchester charges column and its unmatched-invoices box are gone, Florin charges are read-only, and the Remove buttons are gone. A **Brought forward** column carries each month's closing balance into the next: Balance = brought forward + receivable − fees collected − Florin charges, and September 2026 starts at nil (RENT_FEES_START in src/store.js).

## 0.22.2
Rent collected, Matched to and the formula under Balance are removed from the Management fees table. Timberfield credit notes now go to the most specific company (a company named exactly like the contact wins, so David Cass no longer takes the credit notes for Gary Bloch and David Cass). A company with no fees says why under its figure: no credit note in the month, a credit note with no "rent collection" line, only invoices, or a possible contact that is not linked.

## 0.22.3
The table that matched each Timberfield credit note to the landlord company's own bill is removed from the Fees collected drill-in (and from what the Ask box sees), since not every landlord company is in Xero here. The drill-in lists the credit notes behind the figure.

## 0.22.4
A Timberfield credit note line counts as a fee when its description says "rent collection", "Mgmt. Fee" or "Management fee" (any capitalisation).

## 0.22.5
New rate % is read-only on the Management fees page (it is shown as a figure, not a box).

## 0.22.6
The Management fees table is no longer stretched across the page: its columns sit close together.

## 0.22.7
The Management fees month list starts at September 2026, when the new structure began; earlier months are not shown (and the Ask box does not look back past September 2026).

## 0.22.8
A **Balance this month** column (receivable − fees collected − Florin charges) sits before Brought forward; Balance is brought forward plus balance this month.

## 0.22.9
The boxes listing Timberfield credit notes not matched to a company, and Timberfield documents not counted, are removed from the Management fees page. The short note under a company with no fees stays.

## 0.22.10 — September 2026 rate change
The rent collection rate moved to the new rate a few days into September 2026, so for **September 2026 only** Fees collected counts just the credit note lines at the new rate. A line is at the new rate when its description says "new rate" or a percentage equal to the company's New rate %; it is at the old rate, and left out, when it says "old rate" or a different percentage. A line that says neither is counted. Left-out lines are listed, greyed, at the bottom of the Fees collected drill-in. Other months are unchanged. Companies whose new rate equals the target rate are not split.

## 0.22.11
On the Profit and loss, when only some companies are selected (a preset or a custom choice), lines and accounts that are zero for the whole selection are hidden. The whole-group view is unchanged.

## 0.22.12
The Profit and loss, Balance sheet and Management fees remember what you last selected (period, companies, columns, comparison periods, month) when you leave the page and come back. It is stored in this browser.

## 0.23.0 — Cash flow
**Cash flow mapping** (new page) places every balance sheet nominal under a heading on the cash flow report. You can add and rename headings (each in Operating, Investing or Financing), reorder and edit the rules, and place any single nominal by hand. The starting rules: a property name goes to Building additions (accumulated depreciation to Depreciation, non-cash); motor vehicles; other fixed assets one line per name; accounts receivable to New rent arrears; intercompany accounts, or a name that includes another company in the group, to Loan to intercompanies; bank loans and mortgages to Mortgages; debtors, creditors, VAT, accruals and prepayments to Working capital; everything else to Other loans. Retained earnings movements (dividends) show as Dividends and other reserve movements, with the profit closed into retained earnings at each year end taken out.

Under the **Profit and loss**, **Show cash flow reconciliation** reconciles the profit to the movement on the bank accounts for the period and companies selected, with each heading opening to the nominals it was taken from. The whole group nets the intercompany loans; a chosen set of companies shows their balances with the others. Part owned companies: the profit is at your share (as in the report) and the partners' share is added back, because bank balances are at 100
## 0.23.0 - Cash flow
**Cash flow mapping** (new page) places every balance sheet nominal under a heading on the cash flow report. You can add and rename headings (each in Operating, Investing or Financing), reorder and edit the rules, and place any single nominal by hand. The starting rules: a property name goes to Building additions (accumulated depreciation to Depreciation, non-cash); motor vehicles; other fixed assets one line per name; accounts receivable to New rent arrears; intercompany accounts, or a name that includes another company in the group, to Loan to intercompanies; bank loans and mortgages to Mortgages; debtors, creditors, VAT, accruals and prepayments to Working capital; everything else to Other loans. Retained earnings movements (dividends) show as Dividends and other reserve movements, with the profit closed into retained earnings at each year end taken out.

Under the **Profit and loss**, **Show cash flow reconciliation** reconciles the profit to the movement on the bank accounts for the period and companies selected, with each heading opening to the nominals it was taken from. The whole group nets the intercompany loans; a chosen set of companies shows their balances with the others. Part owned companies: the profit is at your share (as in the report) and the partners' share is added back, because bank balances are at 100%.

## 0.23.1
Balance sheet, Companies view: the arrows now sit next to the figures, one per company column (and the Total or Consolidated column), so one company's fixed assets, receivables and so on can be opened without opening the rest of the group. The arrow beside the description is kept in the other views.

### 0.23.2
The cash flow reconciliation under the P&L now follows the report's columns: comparison periods, a column per company (with the total), or entities added together / eliminations / consolidated.

### 0.24.0
Part owned companies (joint ventures) now count at the group's share of assets, liabilities and equity as well as income and expenses, so there is no non-controlling interest line. When intercompany balances are eliminated, what is left owed by or to a joint venture shows as one net line on the balance sheet: Owed by joint ventures (an asset) or Owed to joint ventures (a liability), instead of separate receivable and payable lines. The cash flow reconciliation uses the same shares. Balance sheet month headings no longer repeat the date underneath.

### 0.24.1
The cash flow reconciliation is the full width of the page like the profit and loss. In the Companies view with a single company chosen, the Total column is left out on the profit and loss, balance sheet and cash flow.

### 0.24.2
The profit and loss and balance sheet tables are compact like the cash flow reconciliation (not stretched across the page), with the same column widths.

### 0.24.3
Cash flow reconciliation: opening a heading no longer reloads or flickers (results are kept while you expand), and the Hide button is replaced by an arrow beside the heading. The filters on the profit and loss and balance sheet sit in the page heading, to the right of the title, and the white space around the statements is trimmed so more fits on screen.

### 0.24.4
Removed the explanatory lines under the profit and loss, balance sheet and cash flow reconciliation.

### 0.24.5
Figures on the cash flow reconciliation open the transactions behind them (heading rows and the nominal rows under them), for the period and company of that column.

### 0.24.6
The cash flow reconciliation is part of the profit and loss table itself, directly under Net profit with no gap and the same columns. The notes under the profit and loss are removed.

### 0.24.7
The page is now Profit and loss and cashflow. The cash flow reconciliation is always shown as part of the table, under Net profit, with no show/hide control.

### 0.24.8
The cash flow reconciliation heading has its expansion arrow back: it starts closed, one click opens it, and the page remembers your choice.

### 0.24.9
When comparing months, quarters or a custom span on the Profit and loss and cashflow page, a Total column across all the periods shown sits on the left. The cash flow reconciliation has the same column.

### 0.24.10
Two new financing lines on the cash flow: **Received by / repaid to G Bloch** (any nominal with Bloch in its name) and **Received by / repaid to other directors and partners** (nominals with director, partner or shareholder in the name, among liabilities and current assets). Maps you already saved get both lines added once, without changing anything you edited. Change the wording or a single nominal on the Cash flow mapping page.

### 0.24.11
Cash flow: with every company included, intercompany loans cancel to nil. What is left because a joint venture is counted at its share only appears on its own line, **Lent to / repaid by joint ventures** (the same money as Owed by / to joint ventures on the balance sheet). Any amount still left on **Loan to intercompanies** is a genuine mismatch between two companies' records. Look for it on the Elimination matrix.

### 0.24.12
Cash flow: a fixed asset nominal that is named like a company in the group (for example 48 Montague Street, which is both a property and a company) is now treated as a property, not an intercompany loan. The company-name rule now only applies to loans and balances. Saved mappings are updated once.

### 0.24.13
Cash flow: when Loan to intercompanies does not cancel with every company included, a note under the reconciliation names the companies that make up the leftover.

### 0.24.14
Cash flow: Loan to intercompanies now holds the nominals mapped as intercompany (the same ones the Elimination matrix cancels), plus long-term loans and investments named after another group company. Ordinary debtors and creditors that merely carry a company name are no longer pulled in, because the other company side is not matched and the line would not cancel. The leftover note names the nominals involved.

### 0.24.15
Cash flow mapping page order: Nominals first, then Headings, then Rules.

### 0.24.16
Cash flow: Loan to intercompanies is now exactly the nominals in the Intercompany receivables and Intercompany payables account groups, the same mapping the balance sheet and Elimination matrix use. Matching nominals by a company name is gone. Investment in subsidiaries and subsidiary share capital also sit there so they cancel as they do on the balance sheet.

### 0.24.17
Cash flow: if a company does not reconcile on its own (its trial balances do not balance, or one is missing in the window), a note under the reconciliation names it and the amount.

### 0.24.18
The Elimination matrix has a Month end picker in the page heading, so you can see the intercompany balances at any synced month end (for example the opening date of a cash flow window). It remembers your choice.

### 0.24.19
Cash flow: the operating section ends with one bold subtotal, **Cash generated from operating activities**, which casts net profit and the adjustments above it (the net operating activities total is gone). New rent arrears now reads **Arrears collected** when it is positive and **Increase in tenant debt** when it is negative. Working capital is now **Other working capital**; saved mappings are renamed once.

### 0.24.20
Cash flow mapping: nominals with no balance at the latest month end are listed too, so they can be placed on a heading before money moves through them.

### 0.25.0
Cash flow, mortgages and loans. Borrowing and repayment are now separate lines: **New mortgages and loans drawn** and **Mortgage and loan repayments** (bounce back loans are picked up as loans too). Company by company: (1) a new loan nominal that appears while another loan nominal falls by about the same amount (within 2%) is treated as a loan split into parts and cancels, so a tidy-up journal like that shows nothing; (2) what is left of a new loan nominal in the same period as building additions for that company is set against the additions (a line under Building additions says so), so the outlay is shown net of the loan; (3) anything else that went up is new borrowing and anything that went down is a repayment, so small repayments stay repayments.

### 0.25.1
Cash flow: new financing line **Finance from Heart & Homes**, under the mortgage lines. Any balance sheet nominal with Heart & Homes (or Heart and Homes) in its name goes there. Saved mappings get the line and rule added once; edit the wording on the Cash flow mapping page.

### 0.25.2
Cash flow: a movement on a revaluation reserve (any nominal with revaluation or fair value reserve in its name) now sits under **Building additions**, so a revaluation, which raises the property cost and the reserve with no cash, nets to nil there instead of showing as an outlay. Saved mappings get the rule added once.

### 0.25.3
Cash flow: the contras (a new loan set against a new build, a revaluation reserve set against the property uplift) are no longer separate rows. They are netted straight into the building nominal, so the line is one figure, and the detail shows when you drill into that figure (the note lists what was set against it, and the transactions of those nominals are listed too).

### 0.25.4
- Cash flow mapping has an Exceptions section for one-off journals that moved money between nominals with no cash. In the month given, a rise in a nominal whose name contains the text is set against the nominal it was split from, up to the amount, and shows only as a contra when drilling in. The March 2026 66 Langton Road year end adjustment (£843,020.50) is set up as the first exception.

### 0.25.5
- A new loan in the period of a new build is no longer netted off the building cost. The building cost shows in full and a new line under it, "Building costs financed by new mortgages", shows the borrowing (investing activities). Only the part not used for building stays under new mortgages drawn.

### 0.25.6
- Exceptions work whichever way round the journal is named: when the named nominal is the combined one that fell, the new nominals of the same company that add up to it are set against it. A new loan named after a property (Blithfield, Belton) is taken as financing that property first, so split-out parts of another loan no longer use up the build financing.

- Statement tables (profit and loss, balance sheet, cash flow) and settings tables now keep their natural, narrow column widths instead of stretching across the page.

### 0.25.7
- "Building costs financed by new mortgages" is now found from the journals. A manual journal in the period that debits a building nominal and credits a mortgage or loan nominal is new loan finance (the smaller of the two sides); cash spend on works and legal fees stays in building additions, and revaluations are contra-ed as before. Companies with no transactions synced fall back to the estimate from balances, with a warning.

### 0.25.8
- The new build and loan changes are taken out: no split of mortgages into drawn and repaid, no revaluation or new loan contras against building additions, no "financed by new mortgages" line and no Exceptions section. Mortgages are one line again, as before 0.25.0. Kept: the operating subtotal and labels, zero-balance nominals, Finance from Heart & Homes, and the narrow columns.

### 0.25.9
- Drilling into a figure: manual journal lines now follow the same sign as everything else in the drill (money in positive, money out negative), so a journal that debits a building shows as an outlay and the total agrees with the cash flow line. Before, journals came through with debits positive.

### 0.25.10
- Revaluations are found from the journals. A manual journal in the period that debits a building nominal and credits a revaluation reserve is taken off the build outlay in the Building additions line (and off the reserve movement), so only real spend is left. The line stays one figure and the detail shows when drilling in. Needs the transactions synced; with none, nothing is changed.

### 0.25.11
- Mortgages: a manual journal in the period whose lines are all balance sheet nominals, with a mortgage or loan on one side (for example moving a balance from one loan nominal to a creditor or another heading), is a transfer, not borrowing or repayment. Both sides are taken out of their own lines; the detail shows when drilling in. Needs transactions synced.

### 0.25.12
- Mortgage transfers now only apply to a journal whose lines are all mortgage or loan nominals (a balance moved from one to another). A journal that touches the building or any other line is left alone, so the new build line is no longer affected.

### 0.25.13
- A nominal whose movement is wholly set against others by a journal (a balance moved between mortgage nominals, a revaluation) is no longer listed under its cash flow line. It stays behind the figure, so the journal and its lines show when you drill in.

### 0.25.14
- Mortgage transfers: only the lines of a journal that are on mortgage or loan nominals are looked at, and what one side took out and the other put in cancels up to the smaller side. A journal with an extra line elsewhere (for example a small fee) is no longer skipped as a whole.

### 0.25.15
- Cash flow notes now say what was found for mortgage journals: no transactions stored, transactions stored only from a later date, or how many journals on mortgage nominals were in the period and how many moved a balance between them.

### 0.25.16
- Mortgage transfers: loan nominals are recognised by heading or by name (mortgage, loan, bounce back), wherever the cash flow maps them (not the building, directors, intercompany or Heart & Homes lines), so a balance moved between loan nominals under different lines is netted too. When part of a journal is left unmatched, a note names the journal and its other lines with the line each sits under.

### 0.25.17
- Fix: when a journal had several lines on the same nominal (the Langton Road journal has four), each later line was scaled by a share worked out from the nominal after the earlier lines had already been set against it, so the old loan was not fully netted and the company showed as not reconciling. The share is now fixed once per nominal. Applies to mortgage transfers and revaluations.

### 0.25.18
- Cash flow: Mortgages now sit above the intercompany loans line (a saved mapping on the old order is swapped once). The intercompany line reads **Loan from intercompanies** when the money came in, **Loan to intercompanies** when it went out, and Loan to / from intercompanies when columns differ.

### 0.25.19
- Statement columns are narrower (profit and loss, cash flow, balance sheet), most noticeable on a single company over several months.

### 0.25.20
- Balance sheet: when some companies are chosen, the first column is now **Consolidated** instead of Total. The chosen companies are consolidated on their own, so intercompany balances between them are eliminated and anything owed to or by companies you left out shows in Intercompany and investment differences.

### 0.25.21
- Balance sheet: new line **Directors' loan (G Bloch)** under liabilities, netting all of G Bloch's balances into one figure (a debit balance shows as a negative). It takes nominal 835 and any asset or liability nominal named G Bloch or Gary Bloch. Left out: anything with D Cass in it (joint), drawing, partner and capital accounts, bank accounts and credit cards, equity, and an 835 nominal that names another director. You can still move a nominal by hand on Account mapping. The cash flow puts the same nominals under Received by / repaid to G Bloch.

### 0.25.22
- Balance sheet: a Collapse all button appears in the top left of the table whenever anything is opened, and closes every opened line and column figure.

### 0.25.23
- Profit and loss, a column for each company: every figure now has its own arrow that opens the accounts behind it in that column alone (property expenses open into their categories the same way), as on the balance sheet.

### 0.25.24
- Cash flow, a column for each company: every heading figure has its own arrow that opens the nominals behind it in that column alone. Long nominal names are cut short in the table (hover for the full name).

### 0.25.25
- Overview: profit and loss is measured on the group financial year for every company (year to date from the first day of the group year, not each company's own year end), the entity table too, and there is a new tile **Net profit, last 12 months**. The group year end is a new setting under Group settings on the Entities page (31 March until changed; choose December to start the year on 1 January).

### 0.25.26
- Profit and loss and cash flow: a Collapse all button in the top left of the table closes everything that has been opened, in the profit and loss and in the cash flow below it.

### 0.26.0
- New page **Directors' summary**, for readers who are not finance people. Choose a period (last 3, 6 or 12 months, the financial year so far, or your own end month and number of months) and it tells the story in words: rental income, property costs, operating costs, finance costs and net profit in one tile, and in the next tile where the cash went (the biggest items listed, the small ones grouped as Other cash items) with the cash at the start and at the end underneath.

### 0.26.1
- Directors' summary: a third tile, **What the group owns and owes**, at the end of the period: cash held, total mortgages, book value of fixed assets, market value of the properties and any balance owed to or by the director, with a short paragraph in words. The market value is typed in on the page (a figure and the date of the valuation) and compared with the book value and the mortgages. Long-term liabilities are not shown.

### 0.27.0
- New page **Mortgages**. Import the director's property workbook (the .xlsx with the Data sheet) and it lines each property up with the mortgage accounts in the books, per company: lender, rate, balance in the workbook against balance in the books (with a "ties" check), the interest expected from the workbook against the interest cost in the books over the last 3, 6 or 12 months, loan to value, and the market value at your share. Properties are matched to accounts by the property name in the account name; anything left unmatched can be assigned from a drop-down and is remembered, as are owners that need pointing at a company. Owners with no company in the dashboard (personal, joint) are listed and left out. One button copies the group's market value into the Directors' summary. Importing again replaces the workbook figures and keeps your corrections. The file is read on your computer by the dashboard itself, nothing is sent anywhere.

### 0.27.1
- Mortgages: where finance costs in the books are not counted as mortgage interest, the note now lists the accounts that make up the amount.

### 0.27.2
- Mortgages: interest in the books now comes from Interest and finance costs in the profit and loss, compared by company. Accounts charged most months at a steady amount count as regular interest; rarely or lumpily charged ones (facility fees and the like) are shown as one-off and left out of the comparison. The page shows the monthly finance costs so you can see the pattern. One Xero account can now hold several workbook loans: tick every property it covers and its balance is compared with the sum of those loans.

### 0.27.3
- Mortgages: ignored accounts stay listed under their company with a Restore button, and every assign control has Reset to automatic.

### 0.27.4
- Mortgages: the interest notes under each company only appear when the interest is out by more than £1,000 and 10% of the workbook figure.

### 0.27.5
- Mortgages: the "interest is out" note is removed. All of Interest and finance costs now counts as interest, including large one-off amounts that look like interest adjustments, except accounts whose description says a professional or other charge (fees, legal, valuation, arrangement, facility, broker and so on). Loan-type liability accounts outside the mortgage group (for example a bank named account in other long-term liabilities) are listed under the company as "Other loan-type account, not counted" with a control to count them against a property.

### 0.27.6
- Mortgages: the "Other loan-type account, not counted" rows are removed again.

### 0.27.7
- Account mapping: the column filters work like Excel. Typing in the search box filters the table to the matching values straight away, and with nothing filtered yet, choosing a value shows that one alone (later ticks add to it). No need to Clear all first.

### 0.27.8
- Mortgages: a mortgage account named only after its lender (for example "Castle Trust Mortgage") is now matched to the property when that lender has just one property in the company.

### 0.27.9
- Mortgages: tidier table with aligned figures, one books figure per property (the account names and the change control only show when the balance does not agree), and small differences count as agreeing and show a green "ties" (balance within £100, interest within £50 or 3%). Material differences show as "out by £x".

### 0.27.10
- Mortgages: the interest expected from the workbook is now worked out from each loan's balance and rate, month by month, instead of taking the sheet's monthly figure as interest. On repayment loans that figure is the payment (interest plus capital), so the balance is walked back using the payment and the interest is each month's balance times the rate. Interest only loans are balance times rate. A loan only counts from its start date. A loan with no rate falls back to the sheet's monthly figure.

### 0.27.11
- New balance sheet line **Heart & Homes Ltd** (liabilities, under the directors' loan). It collects every asset or liability nominal with Heart & Homes in its name, in any company, plus the nominal called HH in Southgreen's books. It nets to one line (credit positive), is part of total liabilities, and its cash movement goes under Finance from Heart & Homes in the cash flow. Bank accounts, debtor and creditor control accounts and Heart & Homes' own books (if connected) are left out. It also appears as a group line on the Account mapping page, so any other nominal can be put on it by hand.

### 0.27.12
- Mortgages: a small difference shows a green "ties, out by £x" so the amount is still visible.

### 0.27.13
- Mortgages: a difference is material only if it is more than the higher of 0.5% of the workbook figure and £1,000, for both balances and interest.

### 0.27.14
- Mortgages: an unmatched account now says why (two properties fit equally, the lender has several properties, or nothing in the name matches).

### 0.27.15
- Mortgages: a reconciliation of the books total on the page to the Mortgages line on the balance sheet. It shows ignored accounts, accounts named mortgage that sit outside the Mortgages group, and the group share of part owned companies, then lists each company that differs and why. When they agree it says so in one line.

### 0.27.16
- Mortgages: the workbook balance of a property can be overridden (override under the workbook balance). The comparison, loan to value and interest use your figure, the workbook figure stays shown beneath it, and "Back to the workbook" removes it. Overrides are kept when the workbook is imported again.

### 0.27.17
- Mortgages: the balance override only shows where the balance does not tie (or is already overridden). Shared account rows have an Unshare button, and each company has a collapsed "Match accounts to properties" list where every mortgage account can be matched, shared, ignored or restored.

### 0.27.18
- Mortgages: one line per property and unmatched account (the reason is on hover), shorter column headings; one line per property (name only, the address and the part owned detail are on hover), tighter row spacing.
