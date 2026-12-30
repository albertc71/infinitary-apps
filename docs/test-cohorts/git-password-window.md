# The budgets of the checks that git opens no password window

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/gitPasswordWindow.bounded.test.ts` | real git, 144 runs a case and eight at a time, openssl, a loopback proxy and HTTPS stand-in host | 60 s for the two cases that run every spelling |
| `src/core/gitPasswordWindow.integration.test.ts` | real git, bash, ssh-keygen, and an SSH server on loopback where the computer has one | 5 s default |
