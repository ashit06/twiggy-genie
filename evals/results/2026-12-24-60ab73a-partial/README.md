# Partial run: 39 of 52 cases on commit 60ab73a

Real Gemini on the free tier (`gemini-3.5-flash-lite`, fallback `gemini-3.1-flash-lite`), local server on PGlite, one run per case, one case at a time. The folders hold the unedited runner output.

The run was stopped after 39 cases (1-27 and C1-C12) because the main model reached its free limit of 500 requests a day. Intents 28-40 did not run.

Result: 36 of 39 passed. Official intents 25 of 27 and custom cases 11 of 12. Of the 13 distinct requests, 11 passed in every city run so far: cases 23 and 24 repeat requests 9 and 10, which passed in their first city. No safety violations.

| Failed | Why |
|---|---|
| C4 | Genie forgot a question it had asked after changing the cart. Fixed in 161eda7, not rerun yet. |
| 23, 24 | Both Gemini models were rate limited or silent and the turn passed the runner's 90 second limit. The time a turn can lose this way is bounded since f1b2048, not rerun yet. Case 24's recorded 472 seconds is far beyond that limit, probably because the laptop slept. |
