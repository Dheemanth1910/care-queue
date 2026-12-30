# Legacy online doctor waiting room

Training project built with Node.js, Express, `ws`, TypeScript, React/Vite, and MongoDB. MongoDB stores seeded patients/doctors, queue entries, sessions, and chat messages. Active WebSocket connections and the doctor/patient socket maps live in the single backend process.

## Run

1. Start MongoDB locally on port `27017`.
2. Run `npm.cmd install` in the root, then `npm.cmd run install:all`.
3. Run `npm run dev` from the root.
4. Open `http://localhost:4000`. The API/WebSocket server runs on `http://localhost:3001`.

The first startup seeds 50 doctors (`DOC-001` through `DOC-050`) and 200 patients (`PAT-001` through `PAT-200`). The doctor queue endpoint is `GET /api/v1/queue/getPatient/?doctorId=DOC-001`.

## Deliberate flaws and locations

1. **Connection-owned line entries:** `server/src/index.ts`, the `patient:join` handler creates a new `QueueEntry` with `socketId`; patient numbers are not used for identity.
2. **Immediate removal on close:** `server/src/index.ts` deletes waiting entries immediately in the WebSocket `close` handler, with no grace period.
3. **No presence verification/heartbeat:** admission uses the MongoDB waiting entry and does not require a live patient socket; the optional send to a missing socket is ignored. There is no heartbeat.
4. **No automatic client reconnect:** `client/src/main.tsx` opens one WebSocket and contains no reconnect loop.
5. **Restart loses the active line:** `server/src/index.ts` explicitly deletes active queue entries on startup.

The system intentionally keeps the queue in MongoDB for inspection, but only live WebSocket connections are eligible to receive updates. Sessions are placeholders with shared WebSocket chat and no audio/video.
