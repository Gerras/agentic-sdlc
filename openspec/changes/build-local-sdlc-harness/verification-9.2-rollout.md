# Simulated rollout and native returns

## Read-only watcher

On `fd8f3b4` the workflow selector refused rollout and the delivery policy refused a third traversal. The existing graph validator accepted the nested fixture and rejected both a jump to the outer header and a second inner target, identifying the required header.

Offline scratch probes used the pinned Pi Durable 1.7.0 SQLite owner and native wake path. A two-stage child for A returned before the caller waited for B. Rereading A's identical result after process loss left B waiting. A second stop after B committed preserved its native wake identity. The next process returned B once and another reopen did no work. A separate probe recovered the second inner activation at one inner charge, one outer charge and three cumulative charges. These probes establish native capabilities only.

The fixture now admits a read-only simulated watcher through the existing workflow validator. Native task input pins the workflow and release, and the terminal result identifies the run, invocation and observation. Healthy completed the simulation. Unhealthy and inconclusive blocked, retaining their distinct evidence. A missing release was refused before admission. Both focused tests passed with frozen Bun 1.4.5 and Node 24.22.3. The fixture has no model or release adapter.
