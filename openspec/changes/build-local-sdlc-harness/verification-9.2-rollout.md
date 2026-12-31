# Simulated rollout and native returns

## Read-only watcher

On `fd8f3b4` the workflow selector refused rollout and the delivery policy refused a third traversal. The existing graph validator accepted the nested fixture and rejected both a jump to the outer header and a second inner target, identifying the required header.

Offline scratch probes used the pinned Pi Durable 1.7.0 SQLite owner and native wake path. A two-stage child for A returned before the caller waited for B. Rereading A's identical result after process loss left B waiting. A second stop after B committed preserved its native wake identity. The next process returned B once and another reopen did no work. A separate probe recovered the second inner activation at one inner charge, one outer charge and three cumulative charges. These probes establish native capabilities only.

The fixture now admits a read-only simulated watcher through the existing workflow validator. Native task input pins the workflow and release, and the terminal result identifies the run, invocation and observation. Healthy completed the simulation. Unhealthy and inconclusive blocked, retaining their distinct evidence. A missing release was refused before admission. Both focused tests passed with frozen Bun 1.4.5 and Node 24.22.3. The fixture has no model or release adapter.

## Simulated rollback

The unhealthy route now binds the watcher's observation and the optional trusted grant as separate input ports. The native rollback checkpoint revalidates the original observation and requires an exact match on action, release, rollout and environment. Each simulation has its own UUID even when native task numbers repeat between stores. The only effect is a receipt tied to the observation digest. Three focused tests passed. An embedded grant in the sample, missing or mismatched grants, healthy observations and inconclusive observations produced no rollback receipt.

## Two Judge calls

The primary and confirmation sites now invoke the same two-stage native Judge. Each wait binds the original observation and the unique caller invocation to its owned child. The return checks the actual wake, producer, workflow pin, caller and result, then supplies the bound observation and decision to the next declared route. The simulated rollback requires both decisions. The three focused cases passed. Identical outcomes retained distinct invocation and task identities. Missing, swapped and cross-run earlier decisions were refused.

## Nested re-observation

The declared inner retry returns to Primary with a fresh sample. Confirmation can request a new Watch pass. A committed edge preserves its exact observation and Judge returns in the native successor checkpoint. The next outer pass starts a fresh inner allowance. Total spend is the number of committed edges.

Four focused cases passed. Three inconclusive samples followed by a healthy sample consumed inner activation one, outer activation one and inner activation two. The six Judge calls had distinct identities. Each observation carries its own invocation for its run, header and charged sample, separate from native ownership. Primary retries preserve the digest of the prior observation.

## Process recovery

The fixture stopped after the native wait for confirmation committed. Against that saved call and child ID, the application rejected the primary wake and terminal record. After a second interruption at the confirmation result commit, it also rejected the primary judgment substituted into the confirmation record with the expected wake. Both challenges left the caller unchanged. Native resume produced one return per site from three tasks. Another reopen preserved the same result and task records.

Stopping after the second inner charge recovered all three edges with activation numbers 1, 1 and 2. The resumed simulation finished with six Judge calls and one root. With a further sample pending, run limits of one, two and three stopped at Watch, Primary and Watch respectively. Each retained the inconclusive observation and exact charges without a rollback.

The coordinator independently exercised 27 combinations of run limit, grant and final sample. Only an unhealthy final sample with the matching grant produced a receipt. Seven focused tests passed on the combined source. This is a fixture-only simulation.
