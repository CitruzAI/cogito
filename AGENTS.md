# AGENTS.md

Shared instructions for every coding agent on this repo (Claude Code reads it through CLAUDE.md).

## Estimates (Kamal, 7 Dec 2026)
Agents are the implementers, so never estimate in calendar time (hours, days, weeks, sprints). When asked how long or how big, give:
- **Size:** S (1 session, under 5 files, no unknowns), M (1–2 sessions, one module or feature, minor unknowns), L (3–5 sessions, several modules or one real unknown), XL (more than 5 sessions or several unknowns; split it before starting).
- **Task breakdown:** numbered tasks, each with the files or modules it touches.
- **Agent sessions:** how many focused sessions you expect (one session is one continuous run on one task group).
- **Parallelism:** which tasks can run at the same time.
- **Risks and unknowns** that could grow the scope, and **human-blocking items** (decisions, credentials, reviews, QA).

Read `docs/estimation-log.md` before any new estimate and adjust to its actuals. After every finished feature, append one row to it. If Kamal asks for a date, give agent build effort and human time (review, QA, decisions) on separate lines, never one number. Size is for planning only, never a reason to skip or defer work.

