# Try the local CLI

With Node 24 and Bun 1.4.5, run `bun ci` and `node --run build` in the trusted harness checkout. Its package command points to `dist/v2/command.js`. Use an isolated development shell with that command linked, or run `node /absolute/path/to/agentic-sdlc/dist/v2/command.js start` from an adopting project.

```sh
agentic-sdlc start
agentic-sdlc start --list-tasks --change fix-quantity
agentic-sdlc start --help
```

Bare `start` reads the Git commit at HEAD without contacting a model or modifying the working tree. It looks for a committed `openspec/config.yaml` or `config.yml`. When there are several roots, run it inside the relevant subproject. Redirect stdout for the change list as JSON.

For explicit task inspection run the second command at the Git root. Substitute your change name and add `--spec-root apps/store/openspec` for a nested root. The [task mapping and check requirements](v2/README.md#run-the-delivery-workflow) apply. Explicit options go to the existing Pi workflow. The local model route uses a controlled loopback endpoint. Subscription delivery remains restricted to the supervised pilot.
