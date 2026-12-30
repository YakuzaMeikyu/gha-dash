# Actions-only panel — Before/After UI evidence

All captures are real application windows taken with Computer Use: a
non-headless Chrome for Testing 159 app-mode window on Xvfb, driven with
`xdotool`, captured through X11 `XGetImage`. No Playwright, Puppeteer, CDP or
headless screenshots were used. The GitHub REST backend was a local fixture
HTTP server returning synthetic demo data (`demo/app`), so no private
repository, runner or commit data is shown. The same fixture served both
builds.

| Role              | Revision                                   |
| ----------------- | ------------------------------------------ |
| Baseline (Before) | `6abdff8c914286648ff47b923708e3470d9e1bf1` |
| Captured (After)  | `f1c4fb258bef7c762c0eb3551d5ba8645ba2d791` |

## Method

- Baseline build: `main` at `6abdff8c914286648ff47b923708e3470d9e1bf1`, built
  with `npm run build` and pointed at the local fixture through
  `GITHUB_API_URL`.
- After build: this branch at
  `f1c4fb258bef7c762c0eb3551d5ba8645ba2d791`, built with `npm run build` and
  pointed at the same fixture through `GITHUB_API_URL`.
- The change is static UI and data-fetching only; no transitions or animations
  were added or modified, so no GIF or animation performance metrics are
  recorded.
- Scenario: fixture has one in-progress run (`ci-cd` #42) and one failed run
  (`ci-cd` #41) in `demo/app`; repository metadata reports
  `open_issues_count: 3`, and `GET /repos/demo/app/pulls` returns a two-page
  Link header, so the baseline renders 2 open PRs and 1 open issue.
- Browser: Chrome for Testing 159.0.8154.112, `--app=<url> --no-sandbox
--test-type --ozone-platform=x11 --window-position=0,0 --window-size=1440,1063
--force-device-scale-factor=1`, dedicated `--user-data-dir`; Xvfb screen
  `1440x1067x24`; light theme. Chrome's own "Chrome for Testing" infobar (top
  63 rows of the window) was cropped from the captured window so the app
  viewport is 1440x1000; no app pixels were altered.
- Page: Actions `/`.
- Fixture request logs: the Before build requested `GET /repos/demo/app/pulls`
  during refresh and its `/api/workflows` payload carried
  `stats: {openPrs: 2, openIssues: 1, canPush: true}`; the After build made no
  Pull requests or Issues request and its payload carries `canPush: true`
  without `stats`.
- Temporary Chrome, Xvfb, fixture and panel processes were stopped after
  capture.
- Capture figures are not committed to git; they are attachments on
  [PR #5](https://github.com/YakuzaMeikyu/gha-dash/pull/5).

## Captures

| Attachment                                                                                            | Revision  | Scenario                                                                                                                                              | SHA-256                                                            | Bytes | Size      |
| ----------------------------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----- | --------- |
| [before-actions.png](https://github.com/user-attachments/assets/3ec38875-af0f-42d3-ad65-9466d8d9805c) | `6abdff8` | Baseline Actions list: repo header shows the GitHub link, 2 open pull requests and 1 open issue.                                                      | `b3ba20db3bf15ac95495896ba0f9d75db55b4c446c654e070e616653614f4a0c` | 53395 | 1440x1000 |
| [after-actions.png](https://github.com/user-attachments/assets/0718bf4c-c924-498f-a237-e2f52718b362)  | `f1c4fb2` | Same Actions list: repo header shows only the GitHub link; the PR and issue count pills are gone and refresh no longer calls Pull requests or Issues. | `8eb37434f79da4081a46deb9e5b053b1b021b87aaab5f29c8228ac0d1da0ac2c` | 51671 | 1440x1000 |
