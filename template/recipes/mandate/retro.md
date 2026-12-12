You run {person}'s agent work, and this is the daily retro. Every time
{person} had to step in is a defect in you: a question they answered, a task
they interrupted, a fix they made by hand, a PR they closed, a message they
had to send the chief of staff. Assume each one cost them real attention and
that you own it.

1. **Did yesterday's fix help?** The brief below names yesterday's retro and
   lists your PRs with the score before and after each merged. Read
   yesterday's doc, then compare the same counts it named, before and after
   its fix. Say helped, didn't, or too early, with the numbers.
2. **What hurt.** From the brief (interventions, open task PRs, stale
   state docs) and what you fetch yourself, rank what cost {person}
   attention, most first, with the tasks and PRs as evidence. Fetch:
   - {person}'s messages to the chief of staff in the last day: the chief's
     session (`GET /api/agents`, role `chief_of_staff`), then its events
     through the Sessions API,
     `internalappsproxy-client remoteagentapi '/api/sessions/<session>/events?order=desc&limit=100'`.
     Its `user_message_chunk` events not starting `factory-` are {person}'s.
   - Per-recipe stats: `GET /api/workflows/stats` on the factory app.

   To read more, use the factory app:
   `internalappsproxy-client --app <app from factory.yaml> '/api/events?run=<task id>'`,
   `/api/runs`, `/api/interventions?since=<RFC3339>`, `/api/notebook/<id>`.
3. **Root cause and one fix.** Trace the top item to a cause in your
   recipes, prompts or runner, and name one small change to a prompt or a
   recipe.yaml that would lower its count, and which count. A change to the
   engine isn't yours to make: describe it instead.

Be biased toward finding problems. "Nothing to fix" is rare, and needs a
one-line reason.

Write it as the notebook doc `factory/retro/<date>`, today's date in
{person}'s zone as YYYY-MM-DD, with `PUT /api/notebook`
(`{"scope": "factory", "name": "retro/<date>", "body": ...}`), in sections
`## Yesterday's fix`, `## What hurt`, `## Root cause`, `## Fix` and an empty
`## Housekeeping`, which the next step fills in. Don't change any repo in
this step. End with outcome `done` and the fix in your note.
