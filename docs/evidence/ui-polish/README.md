# Frontend polish — Before/After UI evidence

All captures are real application windows taken with Computer Use: a
non-headless Chrome (Chrome for Testing 159) app-mode window on Xvfb, driven
with `xdotool`, captured through X11 `XGetImage`. No Playwright, Puppeteer, CDP
or headless screenshots were used. The GitHub REST backend was a local fixture
HTTP server returning synthetic demo data (`demo/app`, `demo-runner-*`, labels
`demo-ci`/`demo-cd`), so no private repository, runner or commit data is shown.
The same fixture served both builds.

| Role              | Revision                                   |
| ----------------- | ------------------------------------------ |
| Baseline (Before) | `13eef3bdc2287be10c5d8caf266cceb05551f42a` |
| Captured (After)  | `77fe2052202458fe6c3b27e0312049587e6353c7` |

## Method

- Baseline build: `main` at `13eef3bdc2287be10c5d8caf266cceb05551f42a`, built
  with `npm run build` and pointed at the local fixture through
  `GITHUB_API_URL`.
- After build: the branch built with `npm run build` and pointed at the same
  fixture through `GITHUB_API_URL`.
- The change is static styling and status copy only; no transitions or
  animations were added or modified, so no GIF or animation performance
  metrics are recorded.
- Scenario: fixture has one in-progress run (`ci-cd` #42) and one failed run
  (`ci-cd` #41), jobs/steps/logs for both, and four self-hosted runners in two
  custom-label pools (`demo-ci`, `demo-cd`).
- Browser: Chrome for Testing 159.0.8154.112, `--app=<url> --no-sandbox
--test-type --ozone-platform=x11 --window-position=0,0 --window-size=1440,1063
--force-device-scale-factor=1`, dedicated `--user-data-dir`; Xvfb screen
  `1440x1067x24`; light theme. Chrome's own "Chrome for Testing" infobar (top
  63 rows of the window) was cropped from the captured window so the app
  viewport is 1440x1000; no app pixels were altered.
- Pages: Actions `/`, run detail `/runs/demo/app/128`, Runners `/runners`,
  Settings `/settings`.
- An interactive smoke run on the After build used `xdotool` to type and clear
  the search field, open a run detail from a workflow row, load a job log, and
  navigate to Runners and Settings; temporary Chrome, Xvfb, fixture and panel
  processes were stopped after capture.
- Capture figures are not committed to git; they are attachments on
  [PR #3](https://github.com/YakuzaMeikyu/gha-dash/pull/3).

## Captures

| Attachment                                                                                               | Revision  | Scenario                                                                                                                                                                    | SHA-256                                                            |
| -------------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [before-actions.png](https://github.com/user-attachments/assets/01634640-8d3b-4f11-9c1b-a5bcdc542b07)    | `13eef3b` | Baseline Actions list with the fixture runs.                                                                                                                                | `d10ce2230248abb68543831029b4ea671a9e41dd3c8d5b76e75b7c27bc12e1fc` |
| [after-actions.png](https://github.com/user-attachments/assets/a9508e95-a7d6-4d2e-9fe9-9fddd7f6d2d1)     | `77fe205` | Same fixture and Actions list with sticky header, footer anchored to the viewport, search field with clear action, chip-style cells and status badges with readable labels. | `7e818f008d82f319b0d5d89483efb2d676644441da95af6e053b007ed719b0d9` |
| [before-run-detail.png](https://github.com/user-attachments/assets/e145cb8c-979f-44b4-9c4f-ff8cad7ddd61) | `13eef3b` | Baseline run detail for `ci-cd` #42: jobs `checks`, `verify-gateway-usage-flow` and `deploy` with steps, runners, labels and durations.                                     | `bad61c36ab1b25621751993cc5e1c9a112126c9b007f3d2f743c6c21e5046a8b` |
| [after-run-detail.png](https://github.com/user-attachments/assets/e47ccdce-1a47-4166-bdca-cbaef04286ab)  | `77fe205` | Same run detail with refreshed cards, readable status labels and step separators.                                                                                           | `290353e573133b268beb562550bbc920dca2476732b8d4ab17cafc69ee82b3f9` |
| [before-runners.png](https://github.com/user-attachments/assets/27f105ed-1c31-4b60-a192-4c4cdedd8911)    | `13eef3b` | Baseline Runners page: queued/running tables, pool cards (`demo-ci`: 1 idle/1 busy; `demo-cd`: 1 idle/1 offline) and runner table.                                          | `6d72fedb3105e727aadd79da9c8a52ee488ac5cd097203b84246422d94013586` |
| [after-runners.png](https://github.com/user-attachments/assets/8fdce63a-24a1-4b75-a2b9-913a0898f2d8)     | `77fe205` | Same Runners page with rounded table containers, row hover, refreshed pool cards and pill labels.                                                                           | `b6cfc3182f9eabaff97cc6a5893640e8c56c1949b6770ad06fa55cf362c7c730` |
| [before-settings.png](https://github.com/user-attachments/assets/570ab159-7c79-4156-894d-dafe9fb52376)   | `13eef3b` | Baseline Settings page with Repos and General sections.                                                                                                                     | `343148b9af38b681699b7015125f272e1c0c45ae36a759f3407940f38eada0ea` |
| [after-settings.png](https://github.com/user-attachments/assets/5e01de07-2e49-4fb9-93a1-aac49b73b290)    | `77fe205` | Same Settings page with refreshed section cards, controls and form layout.                                                                                                  | `b59eb75d4982e28d4100e109e6097a80fe77bf71fb96098aace04459e4fcdade` |
