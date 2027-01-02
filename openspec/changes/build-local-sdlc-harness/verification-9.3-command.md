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
