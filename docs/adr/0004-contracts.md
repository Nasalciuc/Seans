# 4. Protobuf for calls and for events

**Problem.** Services are deployed one at a time, so two versions of a contract are always running.
Types shared as a TypeScript package check only the version that was compiled.

**Decision.** Calls and events are described once, in `packages/contracts/proto`. `ts-proto` makes
the types and the codecs. `buf breaking` compares every pull request with the branch it goes into
and stops it if a service still running the old version would misread the new one. Events travel
through RabbitMQ as JSON made from the same definitions, so a message can be read in a terminal.

Towards the browser there is one more contract: the gateway's OpenAPI document, made from the same
Zod schemas that check the requests. The types of the site are generated from it.

**What it costs.** A change that touches a contract needs `pnpm gen` or `pnpm api`. CI runs both
and fails if the result differs from what was committed.
