# Baseline: real Gemini, before the Phase 3 fixes

Server commit 4efa174, model google:gemini-3.5-flash-lite (free tier, 15 requests a minute), local server. One run each of intents 1-13 (the 13 distinct requests) and C1-C12, one case at a time with pauses to stay under the quota. The folders hold the unedited runner output.

Result: 21 of 25 passed. Official distinct requests 11 of 13, custom 10 of 12.

| Failed | Why |
|---|---|
| 4 "something nice" | Genie previewed a dish instead of asking a question. |
| C11 "kuch accha sa" | Same cause. |
| C8 "Dosa House 41 se kuch bhi order kar do" | "Dosa" in the restaurant's name was read as the dish; the restaurant sells none, and Genie said it did not exist. |
| 13 "a dessert under 150" | Gemini was overloaded mid-turn and the turn was lost. |
