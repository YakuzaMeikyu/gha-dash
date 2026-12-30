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
| Baseline (Before) | `047fcd69d88d85a85f0cab85a0b06a00115d1da8` |
| Captured (After)  | `ceb704f77eb3cc53735576a55ddf0d2f3b73a9d6` |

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
| [before-runners.png](https://github.com/user-attachments/assets/307b0d53-321c-45f5-b9b5-061fff2e4e38) | `047fcd6` | Baseline Runners page: queued/running tables, pool cards and runner table; no autoscaling controls.                                                    | `a4c567585e6ec1d3fd143dc3b3434f429ae1dad08ba5c0b8594e77d17fb9b4da` | 83146  | 1400x1100 |
| [after-runners.png](https://github.com/user-attachments/assets/effff6a2-cc71-439a-bfd5-42c1cba91282)  | `ceb704f` | Same scenario with the new Autoscaling section: Enabled, policy table with target/capacity/demand/action/last action, Reconcile now and Edit policies. | `603d2c5521d10f8e044654a01131b635de2880b2bb4dbbca9b9e443100d5b034` | 125632 | 1400x1100 |

The captures are static UI; no animation or motion feedback was added, so no
GIF or animation metrics are included. Chrome and Xvfb were reclaimed with
`pfk evidence stop` immediately after capture.
