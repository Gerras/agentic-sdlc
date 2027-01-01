# Plan producer and delivery input

On `4254edf` saved and in-flow Plans already used the native delivery task and receipt checks. Only rollout had declared its input paths through the workflow validator.

Planning-only now exports the accepted Plan from the registered producer, using the producer's version. Delivery binds the same Plan type through either the planner output or the imported entry. Receipt validation resolves the producing run from that path. The native task retains its existing checkpoints and the original spend and grant checks.

Nine focused cases passed on Node 24.22.3 with frozen Bun 1.4.5. A finding and a competing Plan input were refused. The controlled planning-only run stopped at two submissions. Import accepted at six total, retaining the source report and budget. A changed producer or governing input stopped without further requests. The original five-submission ceiling blocked delivery without overspend. Build, TypeScript and lint passed.
