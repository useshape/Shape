# Performance and verification notes

## Chat transcript parsing

Streaming an assistant reply replaces the last message as new text arrives. The chat UI also scans assistant history for proposed edits and todos on each update. Before the change, these consumers reparsed every historical assistant message on each stream update. `parseMessageForChat` now memoizes parsed chunks by message object in a `WeakMap`; it compares the current content before reuse, so edits and streaming replacements reparse correctly. The UI consumers only read the returned chunks.

The opt-in benchmark in `tests/chat-transcript-parse.test.ts` models 80 assistant messages of 1,627 characters each, 125 successive updates at a nominal 12.5 Hz, and the production history/edit and two todo scans. It runs seven samples and prints the individual durations. In the final same-process A/B run on Windows x64, Node `v24.18.0`, Vitest `v4.1.11`:

| Parser path | Median across 7 samples | Observed range |
| --- | ---: | ---: |
| Direct uncached parse | 3,152 ms | 3,126–3,198 ms |
| Message-object cache | 28.7 ms | 27.7–30.9 ms |

That is about 110× lower median parser-path time for this synthetic workload. The seven-sample set is too small for a useful p95, so the benchmark reports p95 only at 100 or more samples. An earlier uncached run was slower (9,230 ms median), which shows substantial machine/JIT variance; the same-process uncached/cached pair above is the primary comparison.

This measures parser and transcript-scan work only. It is not a release-build, browser paint, end-to-end turn, or model-latency measurement. The regression test checks identical parsed output, reuse for unchanged message objects, and invalidation when message content changes. No timing threshold is enforced because the local results vary with JIT and machine load.

Reproduce the benchmark from the Shape repo root:

```powershell
$env:SHAPE_CHAT_PARSE_BENCH = '1'
npx vitest run tests/chat-transcript-parse.test.ts
```

## Test harness

The project Vitest config now limits workers to 9. Before the cap, the full JS suite timed out its branch-import test at the default 5-second test limit in two runs. Worker-cap comparisons completed at 8 workers in 24.67 seconds, 6 workers in 30.36 seconds, and 9 workers in 22.41 seconds. With the cap, the final integrated JS suite passed 601/601 tests in 22.71 seconds; `npm run test:all` then passed all 385 Rust tests. The dispatch harness now also exercises `extract_archive` against a real in-memory zip fixture and checks the extracted content.

The worker cap improves repeatability and keeps concurrent test startup bounded; the data does not show a large overall suite-time reduction. It is not intended to skip or weaken checks.

## Release and limits

`npm run build` passed, including TypeScript and Next production generation. `npm run tauri:build` built `src-tauri/target/release/app.exe` and produced the Windows NSIS installer, then exited nonzero at the updater-signing step because `TAURI_SIGNING_PRIVATE_KEY` is unavailable. The release executable was launched directly and showed the Shape Code welcome screen. No account authorization or model/provider call was made.

The workspace was tested on Windows x64 only. macOS and Linux release behavior was not tested. The website benchmark and its runtime limitations are documented separately in `website/PERFORMANCE.md`.
