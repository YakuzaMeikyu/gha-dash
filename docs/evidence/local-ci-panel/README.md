# Local CI panel — Before/After UI evidence

All captures are real application windows taken with Computer Use: a non-headless
Google Chrome window on Xvfb, driven with `xdotool`, captured through X11
`XGetImage`. No Playwright, Puppeteer, CDP or headless screenshots were used.
The GitHub REST backend was a local fixture HTTP server returning synthetic demo
data (`demo/app`, `demo-runner-*`, labels `demo-ci`/`demo-cd`), so no private
repository, runner or commit data is shown. The same fixture served both builds.

| Role                 | Revision                                   |
| -------------------- | ------------------------------------------ |
| Baseline (Before)    | `e3209985ae9b88628ca9944e33318b10ad8efcab` |
| Captured (After)     | `2fd67892db1c3cfc96154cb95f790ae07302ae16` |
| Review-hardened code | `27245a0925845c2d040f0f9d4e3d3b9bb4855a70` |

## Method

- Baseline build: upstream `photostructure/gha-dash` at
  `e3209985ae9b88628ca9944e33318b10ad8efcab`, plus a one-line capture-harness
  patch so Octokit reads `GITHUB_API_URL` for the local fixture (UI and
  application logic otherwise unchanged; the patch is not part of this branch).
- After build: this branch built with `npm run build`, pointed at the same
  fixture through `GITHUB_API_URL`.
- Captures were taken from `2fd6789`. The follow-up `27245a0` changes only
  non-visual behaviour: JSON/Origin/repository guards on action routes, legacy
  cache normalization, rate-limited runner refresh, streamed log extraction,
  post-action polling and legacy-run link fallbacks. The rendered fixture
  scenario is unchanged, and the follow-up is covered by the unit tests.
- Scenario: fixture has one in-progress run (`ci-cd` #42) and one failed run
  (`ci-cd` #41), jobs/steps/logs for both, and four self-hosted runners in two
  custom-label pools (`demo-ci`, `demo-cd`).
- Browser: Google Chrome 159.0.8154.112, `--app=<url> --no-sandbox --test-type
--ozone-platform=x11 --window-position=0,0 --window-size=1440,1000
--force-device-scale-factor=1`, dedicated `--user-data-dir`; Xvfb screen
  `1440x1000x24`; light theme (OS default).
- The temporary Chrome, Xvfb, fixture and panel processes were stopped after
  capture.

## Captures

| File                   | Revision                                   | Scenario                                                                                                                                                      | SHA-256                                                            |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `before-dashboard.png` | `e3209985ae9b88628ca9944e33318b10ad8efcab` | Baseline Actions list with the fixture runs. Rows only link out to GitHub; there is no run detail or runner pool page.                                        | `c8668f7b4c4f00d36d1746d6654c2c82cd1799ef015d4ae47f6f7d2f00a3fef4` |
| `after-dashboard.png`  | `2fd6789`                                  | Same fixture and dashboard, now with Actions/Runners/Settings navigation, local run links, external GitHub icon and fork footer.                              | `c80816112e4384d2bf1f903844e80b62d6975620a1dfc24f1a1cceb9e01e56e2` |
| `after-runners.png`    | `2fd6789`                                  | Runners page: queued/running run tables, pool cards (`demo-ci`: 1 idle/1 busy; `demo-cd`: 1 idle/1 offline) and runner table.                                 | `1f337eeab2c1d0a674ceffc6ead61b96ffc2c122ceaff54f1fc165e75beea3c3` |
| `after-run-detail.png` | `2fd6789`                                  | Run detail for `ci-cd` #42: jobs `checks` (success), `verify-gateway-usage-flow` (in progress), `deploy` (queued), with steps, runners, labels and durations. | `02665cec40715caffbd2431e8b52c7b1c459730ab3041d77a9e143730230a9c4` |
| `after-run-log.png`    | `2fd6789`                                  | Same run after pressing **View log** on `checks`: the job log was downloaded, unzipped on the server and shown in the panel.                                  | `653b67125571cf93c2f1ecbe6084c413fd3aa43880cae360f0ba4a53241fe71d` |
| `after-run-failed.png` | `2fd6789`                                  | Failed run `ci-cd` #41 with failure/skipped step icons and Re-run all jobs / Re-run failed jobs controls.                                                     | `d5f2e2b77c24088f7eb915a6a85a38f17cdf6684de6f52db3c9c88e2ff77fdb2` |
| `after-run-rerun.png`  | `2fd6789`                                  | Same failed run after pressing **Re-run failed jobs**: clear success banner `Re-running failed jobs`.                                                         | `f4dd7f75deaa2d508942e706c4ebc1b30951559020f822ec0311a5698104c99e` |

The Run detail and Runner pools pages do not exist on the baseline, so their
Before evidence is the baseline Actions list (clicking a run there only opened
github.com).
