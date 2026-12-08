# Upgrades

There is no upgrade command yet. Today you upgrade a running EDGAR by hand, from a Git checkout or a release tarball.

## Steps

1. **Read what changed.** Read [CHANGELOG.md](../../CHANGELOG.md) and the commits since your version.
2. **Back up the database.** Take a dump or a volume snapshot first. Migrations only move forward; there is no down migration.
3. **Get the new code**, as the service user:

   ```bash
   cd /home/edgar/edgar
   git pull --ff-only
   bun install --frozen-lockfile
   ```

   From a release, download the new tarball, check it against `SHA256SUMS`, and unpack it into a new folder. Point the units at the new folder in step 7, and keep the old one until the upgrade is done, to roll back.

4. **Check the workspace** against the new code:

   ```bash
   bun run edgar doctor /home/edgar/workspace
   ```

   Fix every failure before you go on. A new version can add a required setting or variable.

5. **Set a new release name.** Change `EDGAR_RELEASE` in both units. Each run records the release that started it.
6. **Hold claims, and wait until no run is claimed or running.** As an Admin, with `EDGAR_URL` set, or on the server with `EDGAR_SOCKET` set to the socket of `edgard serve`, which acts as the local service account:

   ```bash
   bun run edgar claims hold --reason "Upgrading"
   bun run edgar claims status
   ```

   From now on no worker claims a run. Runs already claimed or running carry on until they stop or wait. Read the status again until it shows 0 runs claimed or running, then go on. A long agent turn keeps the count above 0 until it ends. The hold is kept in the database, so restarted workers keep it too. If the hold answers `error_claims_busy`, claim passes under way did not end in time; run it again.

7. **Restart the worker first.** It applies new migrations as the owner on start. Several workers wait for each other on a database lock, so only one migrates.

   ```bash
   sudo systemctl restart edgar-work
   journalctl -u edgar-work -n 50
   ```

   Look for the `migrated` log line with the migrations it applied.

8. **Then restart the API.**

   ```bash
   sudo systemctl restart edgar-serve
   curl -s http://127.0.0.1:4100/health
   ```

9. **Check that the worker can start an agent program.** Step 4 skips the agent session checks, since `EDGAR_SESSION_ROOT` is set only in the worker's unit, so read the program's version the way that unit runs it, with `<program>` the agent program your extension starts, such as `claude`:

   ```bash
   sudo systemd-run --wait --pipe --quiet -p User=edgar -p WorkingDirectory=/home/edgar/edgar <program> --version
   ```

   The upgrade is done only when `/health` answers and this prints a version.

10. **Release claims**, so workers claim runs again:

    ```bash
    bun run edgar claims release
    ```

## Runs in flight

A run survives a restart. Its steps are recorded in the database, so a new worker picks it up where it stopped. A step that was running when the worker stopped runs again; that is why outside writes go through the outbox and carry a hidden marker. See [Workflows](../concepts/workflows.md).

A new version can change a workflow's steps. When a worker starts, and every 10 seconds after, it checks every pending, waiting or parked run whose workflow changed. If every step the run already recorded still exists with the same kind and stage, and a waiting run still waits on the same signal, the run carries on under the new steps, and its timeline shows a `run_resumed` line naming the old and new workflow fingerprints. A run waiting on a person at a question the new version no longer asks, such as the question after the review, is not left waiting: the wait closes with no answer, and the run goes on by the new version's rules; an answer a person already gave is still used. While new work is paused (`edgar pause`), such a run keeps waiting under its old steps, since closing its wait would start work the pause holds back; the first check after `edgar resume` closes it. Do not roll back below such a version while a run whose wait it closed is still pending: the older version cannot read the empty answer and fails the run. The same holds for the release that added the `bounce_reads_first` and `full_first_review` knobs: every run it starts or carries over stores them with its project, and its review rounds store the size of the diff and the fix-only diff the reviewer read, which an older release refuses, so let runs in flight finish before you roll back below it. The same holds for the release that has the verifier judge a held change again once CI passed: a run's CI state keeps the head's checks, and a run it judged again keeps that head. A run that release carries over with CI already decided goes on to ready without that second look. The same holds for the release where a revision passes the first change's gates and hands its push to the run that opened the pull request: a revision's state keeps its verifier's verdict and the findings still open, and that run keeps how many pushes it was handed. A run of an older release that is handed a push refuses the signal and goes on waiting for the merge, and a revision carried over after its checks or its reply goes through the gates or the hand-over it had not reached, with a hand-over from a revision no verifier judged counted as held, so the run judges it again with CI. The same holds for the release where a pull request review claims the branch before it pushes and a revision checks the findings left open again: a finding left open keeps its path, a review keeps its writer waits, and a revision's first round keeps the findings it checks again, which an older release refuses, so let runs in flight finish before you roll back below it. A review that release carries over between its checks and its push pushes once without a claim. The same holds for the release that keeps checks only a person can run apart from the findings a review upholds: a review round, a verdict, a plan sent back and a revision may store those checks and the files of edits not pushed, and a run's failure stores its fix, which an older release refuses, so a run held for a person check fails on rollback; let runs in flight finish, or merge or close their pull requests, before you roll back below it. The same holds for the release where the planner waits for a clock time: a run that waits in `plan-wait`, or whose state counts its waits, fails under an older release, which has no such step and refuses those fields, so let such runs finish before you roll back below it. The same holds for the release where the bouncer runs a recorded reproduction again: a review round, and the states between verify and the round, keep the paths the last fix changed, which an older release refuses, so let runs in their review loop finish before you roll back below it. The same holds for the release where a run whose checkout does not hold its base commit goes back once to a fresh checkout: such a run's state keeps `reslotted`, which an older release refuses, so let such runs finish before you roll back below it. The same holds for the release where the bouncer drops a finding only with a kind: a review round keeps the kind of each drop, a finding may be rated `minor`, and a run whose fixer refused after it planned again twice may be at the `restore` step, which an older release refuses or does not have, so let runs in their review loop finish, and runs whose pull request is open reach their merge, before you roll back below it. The same holds for the release where a held draft asks a person to run what holds it: a merge watch may keep `asked` and `remindAt`, a run may wait at the `held` step, a verdict may keep `lifted` and `decisions`, a finding may keep `personNeeds`, and a CI check may be `skipped`, which an older release refuses or does not have. A plan sent back may also keep the real defects the bouncer found outside the change (`outsideDefects`), and a merge watch may keep `until`, the end its wait keeps when a word wakes it and it waits again, both of which an older release refuses. An older release reads a merge watch strictly and refuses `asked`, `remindAt` and `until`, so every merge wait and held draft's wait entered after the deploy goes deaf under it, hearing no merge, close or other word from the forge, not only those of held drafts. That release also keys a held draft's question and its reminder on the head they ask about instead of a count, so their records and card comments carry a commit in their key. Let runs whose pull request is open reach their merge, or merge or close those pull requests, before you roll back below it. Otherwise the run fails with `error_run_workflow_changed`; retry it to start again from its last stage. The worker logs `in-flight runs adopted` with both counts. The same check covers a run handed back after the new worker started and a retry of a run from before the update, which starts with the old steps. A worker takes only runs its own release or an older one created or last carried over, by when each release's first worker started. During a rolling update, a worker still on the older release leaves the runs of the newer one alone, and so does a worker that meets a release it has never seen. A newer release that has no running worker that beat in the last 10 minutes, as after a rollback, counts as gone, and its runs are carried over.

In the release where a wait for a resource another run holds stops counting as an outage, the waits a run journaled before the upgrade carry no mark that says so. A run that was already waiting for a slot environment another run holds, such as a full stack pool, counts those earlier waits toward its 2 hours of outage once, and may fail as exhausted sooner than it would have; retry it from its page. Waits after the upgrade are marked.

A new version can also drop or rename a workflow. Its pending, waiting and parked runs then have no worker to carry them, so a worker that runs agent steps logs `runs stranded` when it starts, with each such workflow, its count and its first run ids. Start a worker of a release that still runs it, or stop each run with `edgar runs stop`.

## If something goes wrong

- Read the last log lines: `edgard` names the failing part and its error codes.
- Look up each code in [Error codes](../reference/errors.md).
- To go back, restore the database backup **and** check out the old code together. Old code does not run on a newer schema: the migrator refuses a migration it does not know.
- Since the release that lets a pause allow several cards, allowed cards live in their own `pause_allowances` table, and the `allowed_project_id` and `allowed_ticket` columns of `pauses` are left in place, empty and unused, until a later release drops them. The release before it does not start on the new schema, since the migrator refuses a database with a migration it does not know. To go back, restore the backup you took before the upgrade, which brings back the one card the pause allowed then, and start the older release with it.
- Since the release that hands a revision's review rounds over with its push, a push handed over to the run that opened the pull request, and that run's state after it, can carry those rounds. A revision run keeps them from its gates until its hand-over, too. An older release refuses state that carries them, so such a run fails under it. Do not go back across this release while a revision run sits between its gates and its hand-over, a hand-over is in flight, or a run that took one is still open.
- Since the release where a wait on other work says what it waits for, a run's state at such a wait carries a `holding` record (the runs and pull requests that hold it, why, and when it checks again), and its state from triage on can carry `overlapWaited` and `overlapFrom` before a plan. A run whose refused "nothing" names a live earlier run can also sit at the new steps `named-wait` and `named-again`. An older release refuses that state and does not know those steps, so such a run fails or strands under it. Do not go back across this release while a run sits at `triage-wait`, `named-wait`, `plan-overlap-wait`, `early-wait`, `overlap-wait` or `writer-wait`, or at triage after a `named-wait`; let those runs move past the wait, or stop them with `edgar runs stop`, first. No table or column changes, so the database needs no restore for this release alone.
- To contain a bad release without going back, stop the workers (`sudo systemctl stop edgar-work`) and fix forward with a new release.
