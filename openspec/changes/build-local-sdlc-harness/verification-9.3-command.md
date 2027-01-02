# Task 9.3 installed command

## Private installation

On `e2eceab`, the compiled entry worked in the development checkout but
`bun pm pack` refused a package without a version. The private development
version permits packing. The file list selects compiled output and the CLI
guides. No registry publication is needed.

On Linux with Node 24.22.3 and Bun 1.4.5, a fresh checkout passed `bun ci`
and `node --run build`. The local archive installed into an empty Bun home.
From a separate Git repository, the installed `agentic-sdlc start` found
`store/backend/openspec`, listed all three committed changes and their
progress, and left the working tree clean. Help worked from the same
directory without arguments pointing to the harness.

The first baseline CLI check used a restrictive file creation mask of
`077`. Six of eleven tests failed. The isolated Docker user could not
read the copied test file. The same controlled case with the standard
`022` mask succeeded, and all eleven command and start tests passed
unchanged. The private state directory and the check mount have different
access requirements. No host permissions or Docker policy were relaxed.

## Check inputs with private checkout permissions

The new production CLI case inherited a restrictive mask from its parent.
It failed before this correction. The supervisor now creates a private
staging directory and mounts only the inner copy. On POSIX the copy gives
the container user read access, preserves executable bits and is verified
against the candidate digest. The sealed checkout stays private and the
container keeps its read-only mount, non-root user and network isolation.

All 18 focused startup, profile and check interruption cases passed on
Linux, including the new run with mask `077`. The test observed the
passing check and confirmed the original check and staging parent were
still inaccessible to group and other users.

## Change inspection and history

The installed picker previously displayed only the selected tasks even
when the change had two waiting runs. The selected change now shows
the existing Durable history in start order, including the latest run,
status and available relative report links. Redirected listing keeps its
existing JSON shape. The default state location is outside the project.
The operator can point to an existing external directory.

All four command cases passed. Two waiting runs remained at four total
controlled requests. A replaced private report did not affect either
status and stayed untouched. The view omitted the marker, token and
absolute state path. An in-project state setting was refused without
creating the directory or sending a request.

## Confirming one task

A nested adopter with two committed changes reached the Pi task picker.
The native Pi catalog resolved the controlled loopback model before
confirmation, with a second check against its digest before reservation.
Start reused the ordinary delivery command, controls, progress, isolated
checks and Pi Durable owner. Six synthetic requests produced an accepted
patch and report for the selected task. Progress identified the writer,
quantity check and Review. No absolute project, profile or state paths
or synthetic key appeared. The adopter remained clean.

All seven command cases passed. Enter on the default Cancel, a moved HEAD,
a changed model endpoint and a project-local profile left no new state
or requests. A completed change offered no new task. Dependency sequencing
and the remaining 9.3 checks are still open.

## Reading a run from the picker

Report rows reuse the interactive summary and Pi Durable read-only history.
Summary construction is separate from the existing publication step.
Selecting either of two waiting reports in a fresh process showed the
chosen UUID without reading or replacing the private files. No decision
token, absolute state path or injected report marker appeared. Both runs
remained at four controlled requests in total. All seven command tests
passed with the new choices.

## Resuming an older pause

A confirmed local pause can continue through the existing resume route.
An ephemeral Pi Chord context value carries the displayed selection to
the exclusive owner. It compares admission, root task, pending request,
checkpoint and budget before lifting the pause. No additional durable
state, task type, operator decision or scheduling policy is required.

The local CLI proof paused run A during its fourth submission, in Implement, then
accepted a newer B. Reading both reports and declining Resume cost
nothing. A different profile was refused. Explicit Resume accepted A
with its original UUID and one held request still counted against eight.
The original order, B's latest marker and B's report bytes were unchanged.
An intervening resume invalidated an open confirmation while preserving
the original Plan decision and its two submissions. No live profile was used.

## Installed command qualification

The first two-run fixture failed when the controlled provider compared B's
Plan to A's. Each simulated endpoint intentionally remembers the exact Plan
for a single run. The final test gives B a separate provider for the same
project and state directory. This also exercises refusal of B's profile
when resuming A.

All nine focused CLI tests passed on Linux. Repacked the built command
and installed the private archive in an empty Bun home. The same nine
cases passed with the copied launch fixture invoking the installed
`agentic-sdlc` on PATH and recognizing that executable in its TTY fixture.
Seeding and competing explicit runs still used the ordinary harness CLI.
Bun blocked one dependency postinstall. No script override was needed.

A separate Linux pseudo-terminal exercise used the installed binary without
a TTY preload, harness path or per-run flags. From a nested project with
two active changes it used default external storage in a disposable home.
Six synthetic requests reached acceptance with a report and patch, the
terminal attributes were restored, and the adopting checkout remained
clean. The terminal capture contained neither the synthetic key nor a
private absolute path. No Windows desktop application was used.

This qualifies individual eligible tasks and confirmed local pause
recovery. It leaves the change open for dependency-ordered delivery,
portable evidence and destination-specific selection, sync and archive.

## Installed help

The installed command originally showed resume examples using the harness
checkout's package script. Installed help now uses `agentic-sdlc start`
and identifies the picker state directory. The installed help case passed
from an empty adopting directory. The nine other command cases passed with
the repacked executable. Both protected source help scenarios passed.
The direct compiled `node --run start -- --help` output matched the
previous build byte for byte.

## Git index comparison

The first local full run flagged the existing isolation test at the raw
index comparison. A focused run reproduced the failure on Git 2.34.1.
The bytes matched immediately after delivery and after
`git --no-optional-locks status`. Running ordinary `git status` then
changed the bytes. Both the isolation and terminal acceptance tests now
disable optional index refreshes on their before and after status reads.
The raw index, worktree and staged status assertions remain in place.

All five isolated delivery and terminal replay cases passed with the
read-only status flag, including the original failure. This correction
changes only the tests and this evidence.
