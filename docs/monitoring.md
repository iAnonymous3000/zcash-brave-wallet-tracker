# Measuring publication freshness

The public [status file](https://ianonymous3000.github.io/zcash-brave-wallet-tracker/data/status.json)
contains the displayed generation and the latest published refresh attempt. A failed attempt
can leave an earlier generation on screen. Runs that fail before publishing cannot appear here.
Compare [refresh jobs](https://github.com/iAnonymous3000/zcash-brave-wallet-tracker/actions/workflows/refresh.yml)
when investigating those gaps.

## One check

Use Node 24 or later from the repository root. Neither command writes observations or sends
notifications. Each makes one public GET with a 15-second timeout and no credentials.

```sh
node scripts/check-publication.ts
node scripts/observe-publication.ts --dry-run
```

The first command is the generation check used by GitHub Actions. Exit 0 means the generation
is at most six hours old, 2 means overdue and 1 means invalid or unavailable. The JSON reports
the latest attempt's age and outcome separately. For affected sources it includes the ages of
the last attempt, successful read, partial read, complete read and retained input where recorded.
A null age means unknown. Partial reads can advance the last success without advancing the last
complete read. An old complete read alone cannot date a particular retained record.

The second command also exits 1 for a fresh generation with a failed refresh, partial or failed
source reads, overdue retained data or incomplete status. See `report.collection.issues` for details.
Both GitHub workflows depend on the same scheduler. A finished scheduled check also lets
`refresh-timer.yml` start a missed refresh; the check itself stays read-only. Use a separate machine to observe publication
without depending on either workflow starting.

## Optional macOS observer

Use a regular account in a logged-in desktop session. Confirm that `command -v node` resolves to a
stable absolute path. The installer records that path, copies the two checks and their tracker
configuration under `~/Library/Application Support/Zcash Brave Wallet Tracker/observer`, and
registers two user LaunchAgents. Subsequent checkouts and code updates do not change the copy.
Run install again to update it or change the Node path. No npm install, access token or server
is needed.

```sh
bash scripts/observer-macos.sh install
# Allow the first check to finish. This can take 15 seconds.
bash scripts/observer-macos.sh status
bash scripts/observer-macos.sh test-notification
```

- The recorder checks on load and every 15 minutes. Allow the first request to finish before
  checking status. It writes the observation even when the site is unreachable.
- A second job checks the recorder every 10 minutes, entirely offline. A missing, unreadable or
  over-20-minute-old observation raises a heartbeat warning. Its recovery means the recorder
  resumed. Check `last.incident` separately for the state of the site.
- Each job submits one local notification on a change in the leading problem and one on recovery.
  Repeated checks of the same problem stay quiet. A failed submission is retried on the next check
  if still relevant. The test sends one local notification without changing alert history.
  Check Notification Center to confirm visibility. An accepted AppleScript command cannot verify
  display or human receipt. Focus and notification permissions can silence banners.
- Check that both jobs appear in `status` and their run counts advance. Between runs, a waiting or
  stopped process is normal. The first automatic heartbeat check runs after ten minutes.
  Wait until `status` shows `"heartbeat":"current"` before manually testing this job.
  An early manual check can send a false missing-sample alert. For an immediate test the
  command below verifies the recorded sample before starting the heartbeat job.

  ```sh
  node scripts/observe-publication.ts --summary && \
    launchctl kickstart "gui/$(id -u)/io.github.ianonymous3000.zcash-brave-observer.heartbeat"
  ```

  If startup is incomplete, check the Node path and reinstall. Avoid running a second recorder
  against the same files.
- Both jobs depend on the same Mac, Node runtime and login session. Sleep, logout, a disabled
  agent or runtime failure can leave blind spots. For continuous monitoring, use an always-on
  machine with separate supervision.

Only public generation times, local check times, a short problem label and alert state are retained
under `observer/state`. No response bodies or error text are saved. At the next recording, samples
older than 14 days plus a 20-minute boundary margin expire. The files stay local. The Pages host
receives ordinary HTTP requests, including the requesting IP address.

To stop both agents and remove their login entries, run `bash scripts/observer-macos.sh uninstall`.
To erase the code copy and history as well, then move the `observer` directory above to Trash.

## Reading the rolling estimate

`node scripts/observe-publication.ts --summary` reads the local history offline. The summary and
heartbeat exit 0 for a current recorder and 1 for missing, invalid or late observations. Times are
milliseconds since the Unix epoch and durations are milliseconds. All shares are fractions.

For each pair of readable observations at most 20 minutes apart, the estimate carries the first
generation forward until the next check and splits the interval at its six-hour expiry. A replacement
counts from when it was observed. The exact deployment time between samples is unknown. This can
overestimate overdue time by a polling interval and miss short outages. Even a partial generation
counts toward publication age. This measure cannot establish source completeness or uptime.

| Field | Interpretation |
| --- | --- |
| `coverage` | Fraction of the last 14 days with estimable generation age |
| `freshMs`, `overdueMs` | Estimated time within and beyond the six-hour limit |
| `unknownMs` | Sum of `unreadableMs` (short intervals touching a failed check) and `unsampledMs` (long gaps and unobserved edges) |
| `freshShareOfWindow` | Estimated fresh time divided by all 336 hours |
| `freshShareOfCovered` | Estimated fresh time divided by covered time, null when coverage is zero |
| `target95` | Met with at least 319.2 estimated fresh hours, missed after more than 16.8 overdue hours, otherwise unknown |

For a different scheduler, invoke `node scripts/observe-publication.ts --record` every 15 minutes
and `node scripts/observe-publication.ts --heartbeat` separately. Without `--notify-macos`, these
write no notifications. The recorder uses the same local directory relative to the account's home.
Use the JSON and exit codes with that scheduler's alert mechanism.

## Offline verification

```sh
node --test tests/publication-age.test.ts tests/publication-observer.test.ts
```

Fixtures simulate rollover, skipped checks, malformed history, a failed delivery and recovery.
On macOS the tests also run the installer’s `prepare` step in a temporary home and exercise the
copied observer with mock data and delivery. No agents are registered during testing.
