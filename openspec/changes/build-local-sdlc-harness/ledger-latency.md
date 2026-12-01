# Local ledger latency

Task 1.2.1 compared the compiled CLI and its store on Windows 11 Pro x64 (Ryzen 5 5600X), with Node 24.22.3, Bun 1.4.5 and OpenSpec 2.2.0. The [native baseline](https://github.com/Gerras/agentic-sdlc/commit/a7d80aac7d5d245dd27cfefe1f2389758dbe6384) used Node's SQLite 3.54.1. The [Prisma revision](https://github.com/Gerras/agentic-sdlc/commit/db0f3a70e140c93c18ee0cd223a0cb284190ec2e) used Prisma 7.10.1 and better-sqlite3 12.11.1 with SQLite 3.53.2.

## Fresh CLI processes

Each sample measured process launch through exit. Each revision had four warmup rounds and 31 measured rounds. The benchmark alternated revision order, rotated command order and checked the output and report paths. Fresh start created the same zero/blank export change in a new directory outside Git. Replay used its retained request key. Pending resume restored a copy of the same ledger and report before each run. Completed resume reused a finished run. The filesystem cache remained warm on the shared Windows host (NTFS, NVMe).

All figures are milliseconds. The last column takes the difference within each round before calculating its median.

| Operation | Native median | Prisma median | Native p95 | Prisma p95 | Median paired change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Help | 533 | 83 | 899 | 154 | -458 |
| Start a new planning run | 3,875 | 4,296 | 7,128 | 7,630 | +354 |
| Replay a retained start key | 533 | 677 | 939 | 1,306 | +189 |
| Resume a pending dispatch | 643 | 841 | 1,126 | 1,371 | +156 |
| Resume a completed dispatch | 564 | 702 | 968 | 1,388 | +162 |

Help benefited from loading the selected controller after argument parsing. Start and resume include process startup, SQLite connection setup and report handling. A new planning run also invokes OpenSpec. Both revisions showed substantial variation on that command.

## Open ledger

Each round seeded 50 runs with the fixture's intake and manifest, reopened the ledger and warmed it with 20 lookups. Each measured batch performed 200 lookups, 20 new starts and 20 acquire-and-complete pairs in sequence. The figures summarize the per-operation average from each of the 31 rounds. A pair includes both durable transactions.

The fixture used 630 bytes of intake JSON and 1,707 bytes of manifest JSON per run. Times are milliseconds.

| Operation | Native median | Prisma median | Native p95 | Prisma p95 | Median paired change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Look up a retained start | 0.20 | 0.59 | 0.28 | 0.90 | +0.36 |
| Create a run and its intent | 5.58 | 6.65 | 17.05 | 10.09 | +0.84 |
| Acquire lease and complete intent | 10.34 | 11.85 | 24.87 | 21.91 | +1.65 |

For this sequential harness, the measured trade-off is a fraction of a second on a fresh start or resume, and roughly one to two extra milliseconds for a durable write or lease-and-complete pair on an open ledger. Long change histories, concurrent throughput and live model calls were outside this benchmark.
