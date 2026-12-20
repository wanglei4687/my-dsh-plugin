# OBS-SCHEMA-01 · Database version safety

**Status:** Implemented, independently reviewed and accepted at source and isolated-package scope. Disposable fixtures prove the v3 schema guard across fresh, legacy pre-trace v0, v1, v2, current v3, future and malformed states; every rejected class fails before any persistent write, including against a pre-existing committed WAL (main DB and `-wal` bytes survive, sidecars remain). Denied schema startup leaves no active writer, worker or timer, while non-schema open errors remain retryable.

**Exact base:** detached `.worktrees/OBS-SCHEMA-01`, HEAD `86e8a123900064b6912313f85926f31ba2db1d95`. Shell Node was `v26.5.0` (`node:sqlite` built-in). No live profile, database, provider or Desktop process was used; all fixtures are disposable under `mkdtemp` in the system temp directory.

## Root causes corrected by this task

1. **P1 — shape validation only ran at `user_version=0`.** The guard's history-table column check lived inside the `version === 0` branch; for `user_version=1..3` it only checked that the three trace tables existed. A v1 database with valid v1 trace tables plus `CREATE TABLE sessions(x TEXT)` passed the preflight, then the opener created `spans`/`events`/`links` and the indexes before failing later at `no such column: profile` (positional `INSERT INTO sessions VALUES(...)` on the wrong shape). v2/v3 malformed history/trace shapes shared the risk. The guard now validates every **present** history table for all supported versions, the version-specific trace-table columns, and classifies every non-`sqlite_%` object for all versions — before WAL/DDL/migration.
2. **P3 — order-agnostic column comparison let reordered columns pass.** `sameColumns` used set equality (`expected.every(name => actual.includes(name))`), so a same-set/reordered shape was accepted while positional `INSERT … VALUES(…)` would bind the wrong columns. It is now ordered: a divergent *or reordered* column list rejects.
3. **P3 — a known-name index with the wrong definition passed.** The guard checked index names only. It now checks, for every present known index, its attached table (`sqlite_master.tbl_name`) and its ordered key-column names (the one expression position of `spans_status` matched by a `null` entry).
4. **P3 — the old/new fixture asserted only the hand-built old shape.** The current-side assertion is now independent: the opener's own fresh-v3 history columns/indexes are read straight off disk and compared to the contract *and* to the hand-built legacy fixture, so neither is the sole source of truth.
5. **P1 — a read-write open checkpointed a pre-existing committed WAL on rejection.** `openDatabase` opened `new DatabaseSync(path)` read-write *before* validating, so when validation threw (future version, malformed shape, foreign object) and the connection closed, SQLite's last-connection checkpoint rewrote the main DB file and deleted `-wal`/`-shm` despite no intended write. A control confirmed a read-only open preserves the main DB and `-wal` bytes (the `-shm` WAL-index may be rebuilt). The opener now runs the same `validateSchemaState` over a **read-only** connection for every existing nonempty database before any read-write open; absent/zero-byte files skip the preflight and initialize as before. Only validated supported states reach the existing read-write migration path.

## Prior defects (first pass, retained)

- A pending trace flush timer survived `close()` and `fatal`; the writer now tracks and clears it.
- Non-table schema objects (views/triggers) bypassed the old `userTables` check; they are now classified.
- The writer-worker latched every initial open error as fatal; only explicit schema/reserved-profile rejections latch now; busy/read-only/disk-full/not-a-db retry.

## Change summary (bounded scope)

The opener, the writer fail-closed/nonfatal handling, and the test/evidence changed; no production schema version or contents changed and no v4 was introduced.

- [`dsh-observability/database.js`](../../dsh-observability/database.js#L30-L213): added ordered history/trace column contracts (`HISTORY_COLUMNS`, `TRACE_V1_COLUMNS`, `TRACE_PROFILE_COLUMNS`), index attached-table + ordered-key contracts (`HISTORY_INDEX_TABLES/COLUMNS`, `TRACE_INDEX_TABLES`, `TRACE_V1_INDEX_COLUMNS`, `TRACE_PROFILE_INDEX_COLUMNS`), and helpers `schemaObjects`, `tableColumns`, `indexColumns`, `indexTable`, `sameColumns` (ordered). `validateHistoryShape` validates every present history table/index for all versions; `validateSchemaState` classifies all objects per version and validates trace tables/indexes for v1 (pre-profile) and v2/v3 (profile-scoped). It runs over a **read-only** connection for every existing nonempty database ([preflight](../../dsh-observability/database.js#L215-L248)) before the read-write open, then again on the read-write connection **before** `PRAGMA journal_mode=WAL`, any `CREATE TABLE/INDEX`, or migration.
- [`dsh-observability/test/schema-version.test.js`](../../dsh-observability/test/schema-version.test.js): 26-test regression suite (up from 17), including the independent old/new shape assertion, the malformed-shape/index/foreign-object regressions, the committed-WAL regressions and the strengthened nonfatal-recovery test below.
- [`dsh-observability/writer-worker.js`](../../dsh-observability/writer-worker.js) and [`dsh-observability/writer.js`](../../dsh-observability/writer.js): fail closed only on an explicit schema/reserved-profile rejection (tearing down the prune and trace-flush timers); every other open error stays nonfatal and retries.
- This document.

## Guard classification (bounded)

- `user_version < 0` or `> 3` → reject (`unsupported observability database: schema version …`).
- `user_version = 0` → accepted only when empty (fresh) or when every object is one of the four history tables (exact ordered columns) or the six history indexes (right table, right ordered key columns). A foreign table, a trace table, a view, a trigger, an unknown index, a divergent/reordered column shape, or a known-name index with the wrong definition is ambiguous and rejected.
- `user_version = 1..3` → the three trace tables must exist with the version's own contract (v1 pre-profile, v2/v3 profile-scoped); a missing or wrong-shaped one rejects. Every present history table/index and trace index must match its verified shape, and no foreign table/view/trigger/index may be layered on top. Missing history tables/indexes are created by the opener below, and missing trace indexes are tolerated (absence is never rejected; only present objects are validated).

**Bounded:** column names/order are checked, **not** column constraints (types, `NOT NULL`, `PRIMARY KEY`/`UNIQUE`/`FOREIGN KEY`). For indexes, the attached table and ordered key column names are checked, **not** the full DDL (expression text, `ASC`/`DESC`, collation); the single `spans_status` expression position is matched by a `null` entry, not by its expression text.

## Verification

| Check | Result |
| --- | --- |
| Focused `node --test dsh-observability/test/schema-version.test.js` | **26/26 pass, 0 skip.** |
| Full `node --test dsh-observability/test/*.test.js` | **199/199 pass, 0 fail, 0 skip.** |
| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs observability` | **PASS** — 199 tests, 199 pass, 0 fail, 0 skip; working-tree and staged whitespace clean. |
| `node scripts/release-matrix.mjs observability` | **PASS (isolated)** — 199 tests, 198 pass, 0 fail, 1 skip. The single skip is the expected `V10 plugin lifecycle` cross-plugin test, which passes in the full-repository run above. Package packs 15 files. |
| `git diff --check` | Clean (no whitespace errors). |

New regressions added this round: v1 **and** v2 malformed history tables; a v0 reordered (same-set) history table; trace tables with the wrong version contract (v2 shape at v1, v1 shape at v2); a v2 trace table missing a required column; a known-name index with wrong key columns and one on the wrong table; the independent old/new history-column-and-index contract assertion; and a sampled foreign-object set (table at v1, view at v2, trigger at v3, index at v3 — not every object×version pair). Non-WAL rejection fixtures assert byte identity, no new objects and no new WAL/SHM sidecars. Two committed-WAL regressions leave a row only in the `-wal` (child exits without a clean close) for a future `user_version` and a malformed history shape, asserting the main DB and `-wal` stay byte-identical and both existing sidecars remain present.

`node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan` **passed** after the lead added the implementation-register entry: 28 documents, 1,000 links, 610 anchors, 33 scheduled packages and 18 acceptance IDs; 12 optional Harness checkout references remain unverified in this detached worktree.

## Resource-safety proof

- `database.js` opens the connection inside `try` and closes with `db?.close()` on any throw. The guard runs over a read-only connection for every existing nonempty database **before** the read-write open, then again on the read-write connection **before** WAL mode, table/index creation and migration, so a denied open performs **zero** persistent writes. Future-version, negative, divergent/reordered-column, malformed-trace and foreign-object rejections leave the file byte-identical with no `-wal`/`-shm` sidecar; and when a pre-existing committed WAL is present, rejection leaves the main DB and `-wal` byte-identical with both sidecars still present (the `-shm` WAL-index may be rebuilt, so its bytes are not asserted).
- The read-only preflight is **not** a concurrency guard: another process could still swap the file between the two opens, and the read-write validation remains the final check. No protection against concurrent schema replacement is claimed.
- `writer-worker.js` `failClosed` clears the 60s `setInterval` prune timer and posts `fatal` only for an explicit schema/reserved-profile rejection. `writer.js` on `fatal`/`close` clears the trace flush timer, so a denied startup leaves no active writer, worker or timer. A non-SQLite (or other nonfatal storage) open does not latch: the writer stays alive and the test now proves actual recovery — after the file is replaced with a valid path the writer reopens, writes a row, and reads it back.

## Remaining issues and review ranges

- Live Desktop acceptance remains separate (ACC-CORE-01); no Desktop/provider evidence is claimed here.
- Final DeepSeek Flash verification returned **ACCEPT** with no findings. Final fresh DeepSeek V4 Pro independent review returned **ACCEPT** with no P1/P2/P3 defects. Earlier independent findings covering shape checks, index definitions, unknown objects, broad fatal classification, trace timers and WAL checkpointing were corrected and rechecked before this acceptance.
- Bounded (documented) limitations: column *constraints* (types/NOT NULL/PK/UNIQUE/FK) are not compared; index expression text and `ASC`/`DESC`/collation are not compared; missing trace indexes are tolerated (the v2→v3 relabel does not recreate them).

Recommended review: `dsh-observability/database.js` L30–213 (contracts + guard) and L215–248 (read-only preflight), `dsh-observability/test/schema-version.test.js` (full suite, esp. the committed-WAL and recovery regressions at the tail).

## Follow-up · required keys and reserved object prefix

On base `da56f929c7f64b018e41e92ea34516a7f13a6048`, a disposable v0 database with the correct `sessions` columns and no primary key was advanced to v3 before statement preparation failed. A v2 trace table with the correct columns and no profile-scoped key also failed after initialization had started. The object scan accepted a v0 database containing an ordinary table called `sqliteaudit` because `_` was a wildcard in its filter.

The read-only preflight checks version-specific primary keys, the generated integer rowid for spans, and the full unique span upsert key. It excludes SQLite internal objects by their literal `sqlite_` prefix. A first independent review found that case-insensitive identity keys could merge distinct span IDs or cause the trace foreign-key check to fail after writes. The guard now requires binary collation on identity key terms and rejects additional unique keys that can change storage behavior. Supported partial databases can still omit history tables. Other column constraints and full index definitions remain outside this check.

Disposable regressions cover migration of a partial v0 database with a retained session row, same-column tables with missing keys, case-insensitive and competing key definitions, and a table whose name resembles SQLite's reserved prefix. Rejected fixtures preserve the main database bytes. The committed-WAL missing-key fixture also preserves WAL bytes and both sidecars. The focused suite retains the standard future-version, legacy migration, reopen, and writer lifecycle cases.

Verification on the corrective source and test diff `f8dc766a2e1132909460d9f89446fd09fdd2ee6d` used Node v26.15.1. `node --test dsh-observability/test/schema-version.test.js` passed 31/31 and `verify.mjs observability` passed 231/231, both without skips. `node scripts/release-matrix.mjs observability` passed 230 tests with the expected cross-plugin lifecycle skip. `verify.mjs plan` passed with 12 optional Harness checkout links unverified in the detached worktree. The lifecycle test needed the existing pinned `sqlite-vec` dependency copied into the task worktree and passed on rerun. Independent Codex review returned ACCEPT after reproducing both collation rejections with unchanged files, version markers, and journal mode. The reviewer independently reran the focused and repository suites with the same counts and reported no unresolved P0/P1. Live Desktop remains under ACC-CORE-01.
