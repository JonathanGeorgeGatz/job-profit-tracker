# The Job Profit Tracker

Drop in your job list and your cost ledger — it works out what every job actually made once the
labor hours are counted, and flags the ones that quietly lost money, blew past their labor estimate,
or are still open past their due date. From the **Build It With AI** series, Episode 38.

**Use it:** open `index.html` in any browser (or the live page). Drop in two CSVs:

1. your **job list** — columns `job_id, job_name, client, status, quoted_revenue, est_labor_hours,
   labor_cost_rate, opened, due` (status is `open` or `closed`)
2. your **cost & billing ledger** — columns `job_id, date, type, description, amount, hours`, where
   `type` is `invoice`, `payment`, `labor`, `material`, `expense`, `subcontractor`, or `change_order`
   (labor rows use the `hours` column; the rest use `amount`)

Press **Count the real profit**, or **Try the sample business** to see it run on fictional data.

It computes, per job: profit = invoices − (labor hours × your cost rate) − materials, expenses and
subs. It flags jobs that lost money, thin margins (dial), labor overruns (dial), open jobs past due,
duplicate and orphan ledger rows, and rows it can't read (listed, never guessed at). When the losing
jobs have erased a real share of the winners' profit, a red banner warns you. Open jobs are shown
in-progress and never counted as final. Everything runs in your browser; your files are never
uploaded.

**In this folder**

- `index.html` — the tool (self-contained; the sample books are built in)
- `sample_jobs.csv`, `sample_entries.csv` — Thornecrest Design-Build, a fictional remodeler; a year
  of books with every fault planted on purpose, including a $38,400 kitchen that lost $2,280
- `checker.py` — an independent re-implementation of the whole rulebook in Python
  (`python3 checker.py sample_jobs.csv sample_entries.csv [targetMarginPct] [laborOverrunPct] [bannerLossPct] [asOf]`)
- `PROMPTS.txt` — the three prompts from the episode, word for word
- `DRAFT1_labor_is_free_DO_NOT_USE.mjs` — the first build, kept so you can see its real bug: it never
  costs labor, so every job looks profitable
- `DRAFT2_before_trust_pass_DO_NOT_USE.mjs` — the second build, before the trust pass: it double-counts
  customer payments as revenue and grades jobs that aren't finished

**What it will not do:** it moves no money, files nothing, and is not accounting advice. It reads your
own jobs and hours and tells you which ones to stop bidding the way you've been bidding them. Confirm
anything it flags against your own records before acting on it.
