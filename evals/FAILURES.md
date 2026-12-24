# Eval failures and what changed

Every failed case from the runs on real Gemini, with its cause and the change it led to. Raw output of the first and last run is in [`results/`](results/).

| Run | Commit | Cases run | Passed |
|---|---|---|---|
| [Baseline, 23 Dec 2026](results/2026-12-23-baseline-paced/README.md) | 4efa174 (local) | 25 (1-13, C1-C12) | 21 |
| Middle run, 24 Dec 2026 | ed42055 (local) | 32 | 27 |
| [Latest, 24 Dec 2026](results/2026-12-24-60ab73a-partial/README.md) | 60ab73a | 39 (1-27, C1-C12) | 36 |

Commits marked local were builds on the development machine and are not in the published history. The middle run's raw output is not published.

On the 25 cases that both the baseline and the latest run cover, the score went from 21 to 24. Each case ran once per run, and the model is not deterministic, so small differences are not proof by themselves.

## Baseline

| Case | What happened | Change |
|---|---|---|
| 4 "something nice", C11 "kuch accha sa" | Genie ordered a dish instead of asking a question. | Code, not the model, decides ask or act (`decide.ts`): an order naming no dish, cuisine, course, spice, price or time gets one question. |
| C8 "Dosa House 41 se kuch bhi order kar do" | "Dosa" in the restaurant's name was read as the dish, so Genie said the restaurant did not exist. | Restaurant names are looked up first, and the order stays with that restaurant. |
| 13 "a dessert under 150" | Gemini was overloaded and the turn was lost. | Each model call retries on a second model; finished tool calls are never repeated. |

## Middle run

| Case | What happened | Change |
|---|---|---|
| 4 "something nice" | The model labelled it small talk, which skipped the question. | The model can no longer downgrade an order the rules recognised. |
| 10 "chinese food, I am allergic to soy" | Genie refused correctly but offered no other cuisine. | The prompt asks for one or two specific alternatives after an empty search. |
| 15 chicken biryani where there is none | Genie did not say clearly that it was unavailable. | The prompt asks Genie to name what is unavailable. |
| 20 desserts where there are none | Genie's answer was right; **the scorer was wrong**. It did not know the wording "no ... spots". | The scorer also accepts "spots", "outlets" and "joints". This made the test more lenient, so it is stated here. |
| 5 | Gemini outage. | See the outage work below. |

## Latest run

| Case | What happened | Change |
|---|---|---|
| C4 "ye wala mat bhejo, kuch kam mirchi wala dikhao" | Genie removed the spicy dosa, offered a milder one and asked "shall I add it?". The user said "you pick, go ahead", and Genie started over with "what are you in the mood for?". It only remembered its question when the cart had not changed. | It now remembers the question in both cases, with a regression test (161eda7). Not rerun on the real model yet. |
| 23 "jain food, gluten free" | Both models were limited or silent. The preview was ready, but Genie kept waiting for a closing sentence. | With a preview ready, Genie never waits for a busy model (f1b2048). Not rerun yet. |
| 24 "chinese food, I am allergic to soy" | Same outage, before Genie could answer. | Time lost to silent models counts toward the turn's wait limit, so the user gets an honest "busy" message (f1b2048). An outage can still fail this case. Not rerun yet. |

## Not covered yet

- Intents 28-40 have not run on the latest version. They repeat earlier requests in other cities.
- The three fixes above are covered by unit tests, not yet by a rerun on the real model.
