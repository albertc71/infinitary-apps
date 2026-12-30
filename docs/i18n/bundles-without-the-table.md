# Bundles without the table

The preload and the frame realm's lib never hold `MESSAGES`,
the compiled catalog's table of every message by name:
each build fails when its bundle keeps it,
naming the imports from the entry and the names in the code that lead to the lookup (`scripts/bundle-catalog-fence.ts`,
`tests/bundle-catalog-fence.test.ts`).
Code either of them runs calls each message by its own function, as `stepWayBackWords` and `checksLeadWords` do beside the saved facts `stepWayBackSaid` and `checksLead`.
It does no work at load that reads a worded constant, since the bundler keeps a call it cannot prove idle and everything that call reads.
