# Runner autoscaling — Before/After UI evidence

Real application windows captured with `pfk evidence` (non-headless Google
Chrome on Xvfb, driven with `xdotool`, X11 `XGetImage` screenshots). No
Playwright, Puppeteer, CDP or headless screenshots were used. Both builds were
served against the same local fixture GitHub API with synthetic data
(`demo/app`, runner pools `demo-ci` and `demo-cd`, one queued run and one
in-progress run) and the same config directory contents. The only click was the
Runners navigation link; viewport 1400x1100; light theme; same scenario.

| Role              | Revision                                   |
| ----------------- | ------------------------------------------ |
| Baseline (Before) | `5baa4ae95fccd8d6b0f40e566636978a505d359e` |
| Captured (After)  | `924edf4294db7228767e534f0cec79d4709a6b96` |

## Scenario

- Fixture repo `demo/app` has a queued run (`ci`, job labels include `demo-ci`)
  and an in-progress run (`deploy`, job labels include `demo-ci`).
- Runner `demo-ci-1` is busy and `demo-cd-1` is idle.
- Config has autoscaling enabled with policies `demo-ci` (0–2, idle timeout 60s)
  and `demo-cd` (0–1, idle timeout 300s), each with a no-op scale command.
- Baseline Runners page shows queue and pools only. After capture additionally
  shows the Autoscaling section: `demo-ci` target 2 (`scale-up`, last action
  `scale-up → 2`) and `demo-cd` holding for its idle timeout.
- Capture steps were identical for both builds: start at `/`, click Runners in
  the header, wait 2.5s, screenshot.

## Captures

| Attachment                                                                                            | Revision  | Scenario                                                                                                                                               | SHA-256                                                            | Bytes  | Size      |
| ----------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------ | --------- |
| [before-runners.png](https://github.com/user-attachments/assets/91b1dc9d-9436-4bd0-bbc3-d2ef56f97040) | `5baa4ae` | Baseline Runners page: queued/running tables, pool cards and runner table; no autoscaling controls.                                                    | `2a574c98218185dec3a60e42b6db1e9484bfef4c86ee3b87be0817a79e46f452` | 82842  | 1400x1100 |
| [after-runners.png](https://github.com/user-attachments/assets/87122763-3970-4712-8d4c-de8ef7a92fdd)  | `924edf4` | Same scenario with the new Autoscaling section: Enabled, policy table with target/capacity/demand/action/last action, Reconcile now and Edit policies. | `b3e3315d8856009b7473d3fb02c56977fc35564ae8a41cdc33d2bbef005e8c9d` | 125330 | 1400x1100 |

The captures are static UI; no animation or motion feedback was added, so no
GIF or animation metrics are included. Chrome and Xvfb were reclaimed with
`pfk evidence stop` immediately after capture.
