# Krikbuzz Live requirements clarifications

This document records decisions supplied to resolve ambiguities in the
Krikbuzz Live Software Requirements Specification (SRS). These decisions
supplement the SRS; they do not replace it.

## Match and innings

- The demo is a T20 match with two innings, up to 20 overs each. An innings
  ends at 10 wickets or when the chase succeeds. A new cycle starts after the
  second innings; `seq` continues increasing across cycles.
- Innings are numbered 1 and 2. Overs are numbered 0 through 19. `legalBall`
  is the count of legal balls in the over after the delivery, from 0 through 6.
  Wides and no-balls do not increase it; byes and leg byes do.
- A first-delivery wide is innings 1, over 0, legalBall 0. The sixth legal
  delivery of the last over is over 19, legalBall 6. The next over in the
  innings increments `over` by one.
- An over locks for predictions when its first delivery is stored, including
  an illegal delivery. If an innings ends mid-over, score the runs already
  recorded. Predictions for overs never bowled are void and score 0.
- Only the next not-yet-started over may be predicted. The first over of the
  first innings is open before play starts.
- For prediction scoring, an adjacent bucket means one neighboring bucket:
  the correct bucket earns 10 points, an adjacent bucket 3, otherwise 0.

## Simulator

- `POST /api/matches/:id/simulate` is admin-only. With no body it produces one
  random ball. Accepted bodies are:
  - `{"action":"wicket"}`
  - `{"action":"four"}`
  - `{"action":"six"}`
  - `{"action":"runs","runs":0|1|2|3}`
- For the `runs` action, `runs` means runs off the bat (`runsBat`) and the
  action adds no extras. Unknown body fields are ignored. There is no pause or
  restart action.
- Success is HTTP 200 with `{"ball": Ball}`. Invalid action or runs value is
  400; missing/invalid token is 401; insufficient role is 403; unknown match
  is 404.
- Random outcome weights are: dot 33%, one 34%, two 5.5%, three 3.5%, four
  10%, six 5%, wicket 4%, wide 2%, no-ball 1%, bye 1%, leg bye 1%.
- A wide and a no-ball each add one extra run. A no-ball has zero bat runs.
  Byes and leg byes add one run and count as legal balls.

## Ball contract

Each ball is represented as:

```json
{
  "type": "ball",
  "matchId": "demo",
  "seq": 1,
  "cycle": 1,
  "innings": 1,
  "over": 0,
  "legalBall": 1,
  "batter": {"id": "p1", "name": "...", "teamId": "t1"},
  "nonStriker": {"id": "p2", "name": "...", "teamId": "t1"},
  "bowler": {"id": "p12", "name": "...", "teamId": "t2"},
  "runsBat": 0,
  "extra": null,
  "wicket": null,
  "createdAt": "ISO-8601 UTC"
}
```

- `extra` is null or `{"type":"wide"|"noball"|"bye"|"legbye","runs":1}`.
- `wicket` is null or
  `{"kind":"bowled"|"caught"|"lbw"|"runout","out":Player}`.
- Wides and no-balls cannot have wickets.
- Every ball is stored with its unique match `seq` before it is broadcast.

## Access, authentication, and limits

- Scoreboard, ball feed, and WebSocket viewing are public. Predictions, chat,
  and Ask the match require login.
- Signup creates fan accounts only. Admin accounts are seeded, not registered.
- Bearer tokens expire after 24 hours.
- Ask the match is limited to 5 requests per user per 60 seconds.
- Chat permits 5 messages per authenticated user in any 10-second window;
  every request attempt counts.

## WebSocket and chat

- If WebSocket `since` is omitted, treat it as the latest `seq` and start live
  without replaying earlier balls.
- For chat history, subscribe and buffer first, then send the latest 50
  messages oldest-first in a `chat_history` message, followed by buffered/live
  messages. Clients deduplicate chat by message `id`.
- WebSocket messages:
  - Commentary: `{"type":"commentary","ballSeq":1,"text":"..."}`
  - Chat: `{"type":"chat","id":"...","user":{"id":"...","name":"..."},"text":"...","createdAt":"..."}`
  - Chat history: `{"type":"chat_history","messages":[chat]}`
  - Over result: `{"type":"over_result","cycle":1,"innings":1,"over":0,"runs":5,"bucket":"0-5"}`
  - Summary: `{"type":"summary","cycle":1,"innings":1,"text":"...","highlights":["...","...","..."]}`
- Only ball events use `seq`. Ball reconnect replay is ordered and gap-free;
  subscribe and buffer before reading history, then send replay and buffered
  balls with sequence deduplication.

## Ask the match and AI

- Approved query keys are `current_score`, `run_rate`, `top_scorer`,
  `best_bowler`, `last_over`, `wickets`, `boundaries`, `match_progress`, and
  `standouts`.
- Current score and run rate refer to the active innings. Other statistics
  cover both innings of the current cycle.
- The current-score answer includes the batting team and the two batters
  currently at the crease, along with runs, wickets, and overs.
- Top scorer means most runs off the bat; ties go to fewer balls faced, then
  `playerId` ascending. Balls faced include no-balls, not wides.
- Best bowler means most wickets, excluding run-outs; ties go to fewer runs
  conceded (bat runs plus wides and no-balls), then fewer legal balls, then
  `playerId` ascending.
- A boundary is a four or six off the bat (`runsBat` 4 or 6); extras do not
  count. `boundaries` returns aggregate boundary counts only; identifying who
  hit a specific or most recent boundary is unsupported and returns the
  standard no-answer response. `last_over` means the most recently completed
  over.
- `match_progress` does not label a match close or one-sided. In the first
  innings it reports the score, overs, wickets, run rate, and that there is no
  target yet. In the chase it reports the target, runs needed, balls remaining,
  wickets in hand, and required run rate. The simulator loops into a new cycle
  after the second innings, so this reports the active cycle rather than a
  completed-match result.
- `standouts` reports the current-cycle top scorer (runs and balls faced) and
  best bowler (credited wickets and runs conceded), using the existing
  tie-break rules. It omits either part when no runs or credited wickets have
  been recorded.
- Ask processing has a 5-second total LLM budget: try Gemini for up to 3
  seconds, then Groq for the remaining time, then keyword matching. Run only
  the approved database query and build the answer from its result. If nothing
  matches, return HTTP 200 with
  `{"answer":"I can't answer that from the match data."}`.
- Commentary may be generated in batches of 10, but each ball gets its own
  line. Fill any missing line with a template.

## REST contracts

- `GET /api/matches/:id/balls`: `since` is optional and defaults to 0. It must
  be a non-negative integer; otherwise return 400 `VALIDATION_ERROR`. If it is
  greater than the latest `seq`, return `{"balls":[]}`. Unknown match returns
  404.
- `GET /api/matches/:id/balls/current` returns only the active cycle and
  innings as `{cycle,innings,latestSeq,target,balls}`, with `latestSeq` as the
  cursor for subsequent replay. The existing
  `GET /api/matches/:id/balls?since=` sequence-history contract is unchanged.
- All listed success responses use HTTP 200:
  - `GET /api/matches`:
    `{"matches":[{"id":"demo","teams":[{"id":"...","name":"..."}],"status":"live","currentCycle":1}]}`
  - `POST /api/matches/:id/predictions`:
    `{"prediction":{"id":"...","matchId":"...","cycle":1,"innings":1,"over":0,"bucket":"0-5","points":null,"createdAt":"..."}}`
  - `GET /api/matches/:id/leaderboard`:
    `{"leaderboard":[{"rank":1,"userId":"...","name":"...","points":13}]}`
  - `POST /api/matches/:id/chat`:
    `{"message":{"id":"...","user":{"id":"...","name":"..."},"text":"...","createdAt":"..."}}`
- Leaderboard points accumulate across all cycles. Sort by points descending,
  then earliest UTC-millisecond time the total was reached, then `userId`
  ascending.
- Standard error envelope:

  ```json
  {"error":{"code":"RATE_LIMITED","message":"Too many messages. Try again in a few seconds."}}
  ```

- Error codes/statuses: `VALIDATION_ERROR` 400, `UNAUTHORIZED` 401,
  `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `ABUSIVE_MESSAGE` 422,
  `RATE_LIMITED` 429, `INTERNAL_ERROR` 500, and `MODERATION_UNAVAILABLE` 503.

## Decisions retained from the SRS assumptions

- Viewing the scoreboard, ball feed, and WebSocket does not require login;
  predictions, chat, and Ask do.
- Runs in an over include extras.
- The match loops forever and `seq` does not reset between cycles.
- The first over of each innings is open for prediction before that innings
  starts.
- During the final over (over index 19), the following innings' first over may
  be predicted; when the second innings reaches its final over, the next
  cycle's first over may be predicted. An early innings transition opens the
  new innings' first over.
