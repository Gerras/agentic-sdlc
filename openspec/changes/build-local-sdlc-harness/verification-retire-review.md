# Review validation and Repair ownership

At #71 (`aab4ad3`), each production Review and acceptance check created a fresh
gate. Only the replay fixture reused its in-memory history. Both paths now
parse the response against the expected binding and mapped scenarios.
Acceptance rechecks the independent receipt, current checks and parsed result.
Pi Durable commits the cause, single charge and child task together.

With Node 24.22.3 and Bun 1.4.5, frozen install, build, TypeScript compilation
and strict validation of all three changes passed. The 24 focused cases in
`pi-repair`, `pi-durable`, `pi-acceptance-evidence` and `pi-check-repair`
passed with controlled providers, real SDK sessions, SQLite and Docker.

- Killing the CLI after the Review commit and reopening twice preserved one
  charge, one Repair task and one edit. The recorded cause matched A's Review
  digest. Six requests preceded the kill and ten completed the run.
- In a disposable interrupted run, replacing the stored rejection response with
  approval for the same binding made the valid retry token fail before any new
  request or edit. Restoring the response recovered the same pending report
  and allowed the original token to release one fresh generation.
- Stale Review bindings and A's check evidence on B could not authorize
  acceptance. A fresh rejection of B could not charge another Repair.
