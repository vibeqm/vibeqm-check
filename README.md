# vibeqm-check

A free self-check for the **Vibe Quality Model (VibeQM)**: run it on a git
repository and it tells you the level the evidence supports, what is missing for
the next one, and how to close each gap.

The Vibe Quality Model takes AI-assisted development from ad-hoc to professional:
requirements, tests that can fail, real reviews, security scans and records, done
largely by the AI agent itself, at a quality that employers and customers can trust.
Five levels, each defined by evidence anyone can open. More at
[vibeqm.com](https://vibeqm.com).

## Run it

```bash
npx vibeqm-check            # in the repository to assess
npx vibeqm-check path/to/repo
npx vibeqm-check --json     # machine-readable results
npx vibeqm-check --out report.md   # write the report to a file (or report.json)
npx vibeqm-check --offline  # never ask the code host
npx vibeqm-check init       # create the Level 2 template files, after you confirm
npx vibeqm-check --help
```

Requires Node.js 20 or later and git.

The tool was first called `vqm-check`, the name the first editions of the book use.
npm publishes it as `vibeqm-check`; installed (`npm install -g vibeqm-check`), it
answers to both names.

## Read-only and private

- **It changes nothing on its own.** The tool reads the repository and its git
  history; it writes no files, commits, settings or hooks. There are three
  exceptions, all only when you ask: a report you request with `--out`, written
  where you say; the template files `vibeqm-check init` creates after you
  confirm the list; and `VibeQM/metrics/NUMBERS.md`, written by `vibeqm-check
  numbers`. None overwrites a file it didn't write, and none commits.
- **It sends nothing to us.** There is no account, no telemetry and no server of ours
  involved: the checks run on your machine, and the report is printed there.
- **The one outside call is optional and yours.** If the GitHub CLI (`gh`) is logged
  in, the tool asks GitHub, with your own login, for this repository's CI runs,
  merged pull requests and branch rules, read-only, to see checks that failed, reviews that
  happened. `--offline` turns that off.
- The AI prompt it prints goes nowhere by itself; you decide whether to give it to
  your coding agent.

Inside an AI coding agent, run it as a shell command (in Claude Code:
`! npx vibeqm-check`). The report is written so the agent can act on it.

## Start from the templates

`npx vibeqm-check init` creates the files a repository needs for Level 2: a rules file
for AI agents (`AGENTS.md`), agent permissions, a blocking pre-commit hook
(`.githooks/pre-commit`, enabled with `git config core.hooksPath .githooks`), a CI
workflow with secret scanning and static security analysis, issue and pull request
templates, and short requirements, decisions and plan files under `VibeQM/`. It
shows the list first, skips files that already exist, and writes only after you say
yes (`--yes` when not run in a terminal). The blanks your repository answers (the
test and build commands, the description) are filled; fill the rest of the `<...>`
with your repository's facts, or let your agent do it. The checks don't count a file
that still has blanks. The templates come from the
[companion repository](https://github.com/vibeqm/vqm).

## What you get

- **The level** your repository's evidence supports, Level 1 to 3. Levels 4 and 5
  need measurements over time, which this version does not yet compute.
- **How far the next level is, and who does what.** The result leads with the
  distance ("Level 2 is 4 items away"), what is already met, how many of the open
  items your AI agent can do alone and how many need an answer from you, today's
  level, and the autonomy the next level earns.
- **Every check, with one of four results:**
  - **Met:** the evidence exists, and the report names it (a file, a setting, a hook,
    a commit).
  - **Not met:** the tool looked and the evidence is absent.
  - **Not visible:** the evidence lives outside the repository (for example settings
    on your code host). It counts as not met until a person attaches proof. With the
    GitHub CLI logged in, the tool reads branch protection and required checks
    itself.
  - **In place:** the practice is set up and recorded but counts with use (peer
    review counts after 10 reviewed changes; one unreviewed push restarts the count).
    The result shows the count, so you see when it will be met.
- **For every open check:** why it matters, concrete steps for this repository, how to
  confirm it worked, an estimate in minutes, and who it needs: your agent alone, an
  answer from you, a setting on the code host, or use.
- **A prompt** at the end that your AI coding agent can follow to close the gaps,
  cheapest first. The prompt tells the agent to do everything it can alone first and
  then ask you for the rest in one message, to produce real evidence, and to ask you
  before writing any proof on your behalf.

## What counts as a peer review

Review once per push or pull request, not per commit: one review covers every commit
since the last reviewed one, and nothing should reach staging or production
unreviewed. Commits not pushed yet are not counted until they are pushed. A commit
counts as reviewed when any of these holds:

- it carries a `Reviewed-by:` trailer naming a person (`Name <email>`) or a model from
  a company that did not write the change, and a review record exists: a review file
  added in the same commit, or a review file (under a `reviews/` folder) that names it;
- a pull request holding it was approved, or had changes requested, by someone other
  than its author (read from GitHub);
- a push-review record with a passing verdict, written by a hook for the range of
  commits being pushed, by a model from another company, covers it.

The reviewer doesn't have to cost money: a person counts, and so does an open-weight
model from another company run locally (for example with Ollama), or a free API tier such as Google's Gemini API (read its data terms: free-tier content may be used to improve Google's products).
A chat subscription alone gives no API a hook can call.

Review is measured from the first reviewed change: earlier history is never claimed as
reviewed. After 10 changes, all of them reviewed, the check reads **Met**: the count
looks for a habit of peer review, not a setup (one reviewed push shows the review
exists; ten in a row show it happens every time). Any change
since then without a review reads **Not met**.

## The numbers, with the commits behind them

```bash
npx vibeqm-check numbers        # writes VibeQM/metrics/NUMBERS.md
npx vibeqm-check numbers --print
```

Counts what the repository's own records show, and links every number to the commits
and records behind it:

- pushes reviewed by an AI peer, pushes the review blocked, and what became of each
  block: **fixed** (the commits that fixed it, then the passing review), **overruled**
  by the owner as a false positive (the row in `reviews/push/OVERRULED.md`), **passed when asked
  again, unchanged** (neither a fix nor an overrule), or still open;
- every finding the reviews raised (security, correctness, questions), the ones that
  stopped a push and the recommendations in pushes that passed, each with its text;
- for each review, which model wrote the change (`Model:` or `Co-Authored-By:`
  trailers) and which model reviewed it, and a table of who wrote, who caught;
- CI runs that failed, with the run and the commit (with `gh` logged in), and commits
  the local checks refused, from `VibeQM/metrics/CHECK_FAILURES.tsv`: the pre-commit
  hook `init` writes adds a row there on every refusal;
- the same numbers month by month.

What the repository doesn't record is shown as not recorded, never estimated. Commit
the file and it reads on GitHub with working links; run it again to refresh it.

## Proof for what the tool can't see

Some evidence cannot be read from a repository: branch protection on your code host,
a planted-fault drill that predates the history, a note on how production is kept
apart. Record it in a `vqm-proof.json` file, in the repository or any parent folder
(files in parent folders are merged; for the same check, the nearest wins):

```json
{
  "proofs": [
    {
      "gate": "Checks seen to fail",
      "evidence": "Planted fault: broke a unit test, the pre-commit hook refused the commit",
      "by": "A. Person",
      "date": "2026-10-10",
      "ref": "docs/drills.md"
    }
  ]
}
```

A proof only turns **Not visible** (or **In place**, for history the tool does not
claim) into **Met (attested)**. It never overrides **Not
met**, because what the tool saw outranks what anyone says. Proof is signed by a
named person and expires after a year.

## In a GitHub workflow

Run the checks on every pull request, so a level that slips is noticed on the change
that caused it. The report appears on the run's summary page.

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }      # the checks sample history
- uses: vibeqm/vibeqm-check@v0.5.0
  with: { min-level: 2 }        # optional: fail the run below this level
```

To let the action read the repository's CI runs, pull requests and branch rules,
give the job read access (`permissions: { contents: read, actions: read, pull-requests: read }`).
Pass `offline: true` to read the repository only.

## We run it on ourselves

This repository is assessed by its own tool on every push: the `self-check` workflow
runs the action on this repository, and the report is on each run's summary page
([Actions](https://github.com/vibeqm/vibeqm-check/actions/workflows/self-check.yml)).
The latest report is committed as [`docs/SELF_ASSESSMENT.md`](docs/SELF_ASSESSMENT.md).

As of 2026-11-16: **Level 2, self-checked, all 13 gates met.** Peer review: every
push since 2026-10-21 was reviewed by a model from another company (records in
[`reviews/push/`](reviews/push/)); the gate needs 10 reviewed changes in a row because
it looks for a habit of peer review, not a setup. `main` is protected for everyone,
the maintainer included: every change arrives as a pull request and merges after CI
passes. Planted-fault drills are in [`docs/DRILLS.md`](docs/DRILLS.md). Level 3 is next.

## What it is, and what it is not

`vibeqm-check` is the scripted half of the VibeQM assessment procedure: the facts a command
can establish. A formal VibeQM assessment adds judgment by two AI models from different
companies, the lower result standing if they disagree, and a person's countersignature.
The tool's own result is stated as **"VibeQM self-checked: Level N (fact checks only)"**;
the countersigned result of the full procedure is stated as **"VibeQM assessed: Level N"**,
with the date and the assessor.
No official body stands behind the levels, and a VibeQM level is not equivalent to a
level in any other model.

The Vibe Quality Model is an independent framework.

## Develop

```bash
npm install
npm test        # builds, then runs the tests: each check is tested against small
                # repositories built to pass or fail it
node dist/src/cli.js [path]
```

## License

MIT. See [LICENSE](LICENSE).
