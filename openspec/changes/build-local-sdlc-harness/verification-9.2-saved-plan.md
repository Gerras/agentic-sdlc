# Saved Plan delivery

## Planning outcome

On #131 the ordinary CLI rejected `--workflow plan` and `--from-plan` with zero submissions. The existing Plan gate waited after two submissions and Stop ended unverified. Pi's fresh in-memory agent session produced a receipt, and the native Durable task already owned the Run and Budget documents. The missing decision was a distinct successful planning outcome.

The native task now distinguishes a planning result from delivery acceptance and a stopped run. The planning result binds the versioned Plan, original producer and submission evidence. No public start option is enabled at this step. The two existing ordinary delivery replay cases passed on Node 24.22.3 with frozen Bun 1.4.5.

## Planning only

`--workflow plan` now commits the validated read-only Plan, producer and spend as a versioned terminal result with status `planned`. A disposable external repository and controlled endpoint on Node 24.22.3 with frozen Bun 1.4.5 recorded two settled submissions of six. Start replay, resume and history preserved the status and evidence without new calls, writers, attempts or acceptance. An altered producer failed validation. A delivery gate and high risk both stopped before dispatch. The high-risk fixture initially lacked the committed risk rule. After adding it, both focused cases passed. The two ordinary acceptance replay cases also passed.

An early preview added a workflow field to ordinary start fingerprints. Restoring the original shape preserved a retained #131 delivery key. Both the default and explicit `--workflow delivery` replayed the exact original report at six total submissions. Direct Node 24 source help passed.

## Source evidence

The existing read-only history path now also reads a planning source by its reserved UUID. It checks the terminal task, sealed Run, producer and original Budget against the catalog. It returns the exact receipt, immutable input digest and original reservations. Replacing the derived report with stale text left it untouched on lookup. The source returned its original Plan and spend, then refused a substituted native session. Seven focused planning, history and start recovery cases passed.

## Delivery from a saved Plan

The local CLI now accepts `--from-plan <run UUID>` on a new delivery start. It checks the fresh committed inputs and preserves the original Plan and reservations in the native admission transaction. The existing Plan phase releases Implement without opening another planner. The original receipt retains its source UUID. Writer, check and reviewer evidence belong to the new run.

Three focused cases passed. The combined ceiling of six covered two original Plan submissions and four fresh Implement and Review submissions. The destination's inherited budget matched the original exactly. The independent reviewer and named check verified the new candidate. Start replay and resume were byte-identical with no additional sends. The source report stayed unchanged.

## Recovery and refusal

Seven focused planning and import cases passed on the combined source. After process loss at the native admission commit, a retained start showed the original Plan, two charged submissions and no writer. Explicit resume accepted once at six total submissions. A five-submission ceiling blocked completion without overspending. A changed producer stopped both reopens at two calls. A changed base, configured model, limit, incompatible gate or mixed workflow also stopped before any new submission.

The first implementation added a cyclic import through a new saved Plan module. Keeping the validation with the existing Plan receipt and the result type with the terminal outcome restored the original compiled components of 17 and two modules. The coordinator runs the combined Windows suite with the CLI preview on top of this stack.
