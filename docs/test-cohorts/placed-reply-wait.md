# Card reply waiting on an out-of-reach computer

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/placed/placedReach.replyWait.test.ts` | a placed task's home and computer from `tests/helpers/placedWorld.ts` with git at the run's own priority: a card reply held while the work computer is out of reach, one handed over before the home noticed, suppressed by competing holds, and delivered after reconnecting | 10 s, as `placedReach.test.ts` |
