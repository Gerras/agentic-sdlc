# Saved Plan delivery

## Planning outcome

On #131 the ordinary CLI rejected `--workflow plan` and `--from-plan` with zero submissions. The existing Plan gate waited after two submissions and Stop ended unverified. Pi's fresh in-memory agent session produced a receipt, and the native Durable task already owned the Run and Budget documents. The missing decision was a distinct successful planning outcome.

The native task now distinguishes a planning result from delivery acceptance and a stopped run. The planning result binds the versioned Plan, original producer and submission evidence. No public start option is enabled at this step. The two existing ordinary delivery replay cases passed on Node 24.22.3 with frozen Bun 1.4.5.
