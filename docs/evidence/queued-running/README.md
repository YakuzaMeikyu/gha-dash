# Queued vs running — Before/After UI evidence

All captures are real application windows taken with Computer Use: a
non-headless Chrome for Testing 159 app-mode window on Xvfb, driven with
`xdotool`, captured through X11 `XGetImage`. No Playwright, Puppeteer, CDP or
headless screenshots were used. The GitHub REST backend was a local fixture
HTTP server returning synthetic demo data (`demo/app`), so no private
repository, runner or commit data is shown. The same fixture served both builds.

| Role              | Revision                                  |
| ----------------- | ----------------------------------------- |
| Baseline (Before) | `047fcd6` (`main`)                        |
| Captured (After)  | `7b206059242c8be62a88c36d644cebcc04c29fb` |

## Method

- Baseline build: `main` at `047fcd6`, built with `npm run build` and pointed at
  the local fixture through `GITHUB_API_URL`.
- After build: this branch at `7b206059242c8be62a88c36d644cebcc04c29fb`, built
  with `npm run build` and pointed at the same fixture through
  `GITHUB_API_URL`.
- The change is static UI and data-fetching only; no transitions or animations
  were added or modified, so no GIF or animation performance metrics are
  recorded. The existing spinner for `in_progress` badges and repo dots is
  unchanged; the running job/step icon is a new static filled indicator.
- Scenario: the fixture serves three `ci-cd` runs for `demo/app`:
  - #42 (`a1b2c3d`, branch `main`): the workflow run and its check suite report
    `queued`, while the `deploy` job is `in_progress` and `checks` is
    `completed`. This is the lagging aggregate shape observed on real GitHub
    runs.
  - #41 (`d4e5f6a`, branch `deploy-retry`): the workflow run and its check
    suite report `in_progress`, while the `checks` and `build` jobs are both
    `queued` (waiting for a runner).
  - #40 (`f1e2d3c`, branch `main`): completed run with `success`.
- Fixture request logs: the Before build set active run status from
  `GET /repos/demo/app/check-suites/9001` and `/9002`; the After build instead
  requested `/repos/demo/app/actions/runs/128/jobs?filter=latest` and
  `/actions/runs/127/jobs?filter=latest` and made no check-suite request for the
  active runs.
- Browser: Chrome for Testing 159.0.8154.112, `--app=<url> --no-sandbox
--test-type --ozone-platform=x11 --window-position=0,0 --window-size=1440x1063
--force-device-scale-factor=1`, dedicated `--user-data-dir`; Xvfb screen
  `1440x1067x24`; light theme. Chrome's own "Chrome for Testing" infobar (top
  63 rows of the window) was cropped from the captured window so the app
  viewport is 1440x1000; no app pixels were altered.
- Pages: Actions `/`, Runner pools `/runners`, Run detail `/runs/demo/app/128`
  and `/runs/demo/app/127`.
- Temporary Chrome, Xvfb, fixture and panel processes were stopped after
  capture.
- Capture figures are not committed to git; they are attachments on
  [PR #7](https://github.com/YakuzaMeikyu/gha-dash/pull/7).

## Captures

| Attachment                                                                                            | Revision  | Scenario                                                                                                                                                         | SHA-256                                                            | Bytes  | Size      |
| ----------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------ | --------- |
| [before-actions.png](https://github.com/user-attachments/assets/15a8628e-ac0b-408e-9868-4a694decd136) | `047fcd6` | Actions list: #42 shows **Queued** although its deploy job is running; #41 shows **In progress** although both jobs are queued.                                  | `4e6481da851df2daa0fe88aa6b3d29e516b998fb143a29c05231aeb890942a7c` | 60270  | 1440x1000 |
| [after-actions.png](https://github.com/user-attachments/assets/789f377d-8152-4c42-8897-d7309ee4f8cd)  | `7b20605` | Actions list: #42 shows **Running** with a spinner; #41 shows **Queued**.                                                                                        | `e40b1d8fec9ff5e7a1113bfedfbe9a25e10418a958d565d9c9537f08167dbd74` | 60499  | 1440x1000 |
| [before-runners.png](https://github.com/user-attachments/assets/fdbe518f-a8bc-4d5d-902f-d5461783b3d3) | `047fcd6` | Runner pools: #42 appears under **Queued runs**; #41 appears under **Running now** although both its jobs are queued.                                            | `6ffd685d08bd8d20466f92547d72c652f2fcbb145e958ca9d2ea350c48a681a7` | 105100 | 1440x1000 |
| [after-runners.png](https://github.com/user-attachments/assets/41af6634-4348-49da-a6fe-7acdfc809485)  | `7b20605` | Runner pools: #41 appears under **Queued runs**; #42 appears under **Running now** with a spinner.                                                               | `d2d0eb38cbbd24489f3d56bce80b4af9b0ac856c5b8c16dad7c5ebb2c0c1eca9` | 104844 | 1440x1000 |
| [before-run128.png](https://github.com/user-attachments/assets/7b202172-e761-472a-ab52-3c58b8df458a)  | `047fcd6` | Run #42 detail: header says **Queued**, jobs footer says Queued, while the deploy job says **In progress** with an empty status icon.                            | `e85de62c830c8af007fc77ec5125c02dd0f6a246f6c35c86b18660bfda56bf97` | 82416  | 1440x1000 |
| [after-run128.png](https://github.com/user-attachments/assets/f9cc30fc-c110-47fe-b2a4-abdbb3c0ebe3)   | `7b20605` | Run #42 detail: header and jobs footer say **Running**; the deploy job and its running step use a filled amber icon while the queued step keeps its hollow ring. | `56361ce76961e80e074d26917e0115ce59d3f916cdaf3baacafd79ecc0540bea` | 82955  | 1440x1000 |
| [before-run127.png](https://github.com/user-attachments/assets/7d945951-c3cb-4561-8094-e65cceb52f5d)  | `047fcd6` | Run #41 detail: header and jobs footer say **In progress** while both the checks and build jobs are **Queued**.                                                  | `a68ce0bbff275a72185a5ca8afc18d6e1c0602402f196e328d88b03a2dd336d7` | 62113  | 1440x1000 |
| [after-run127.png](https://github.com/user-attachments/assets/f460b101-0d86-43b2-b2e7-729f5bb0815c)   | `7b20605` | Run #41 detail: header and jobs footer say **Queued**; both jobs show **Queued** with hollow icons.                                                              | `01b6b584718d720c1b1a71d8fd0ec592a5f8b608d2aac986d4eb5c0787ddb556` | 61140  | 1440x1000 |
