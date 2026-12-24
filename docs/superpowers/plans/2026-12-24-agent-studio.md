# Agent Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A Hebrew studio where two operators create, test, publish and cost AI agents for small businesses.

**Architecture:** One Node HTTP server (no framework) serves a static RTL SPA, a public chat page and a JSON API. SQLite holds all data. `runTurn` calls Claude with two strict tools and returns text, usage and captured lead.

**Tech Stack:** Node >= 22.13, `node:sqlite`, `@anthropic-ai/sdk`, vanilla JS, `node:test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-24-agent-studio-design.md`

## Global Constraints

- UI and agent replies are Hebrew, RTL, phone first.
- Default model `claude-opus-5-6`; also `claude-sonnet-5-6`, `claude-haiku-5-5`.
- Every API response's usage is recorded, including failed turns and test chats.
- No secrets or customer data in the repo.

## Review Focus

- API error mid-conversation: visitor sees a Hebrew retry message; history stays valid.
- Visitor passes another agent's conversation id: starts nothing, 404.
- Visitor double-sends: second concurrent message gets 409, not interleaved history.
- Invalid phone given for a lead: not saved, agent told to ask again.
- Monthly cap reached or agent paused: no API call is made.

### Task 1: Pure logic
**Files:** `src/pricing.js`, `src/prompt.js`, `src/phone.js`; test `tests/logic.test.js`
**Produces:** `costUsd(model, usage)`, `responseCost(response) -> {costUsd, inputTokens, outputTokens}`, `MODELS`, `buildSystemPrompt(agent, corrections)`, `normalizePhone(s) -> '05...'|null`, `waNumber(phone)`
- [ ] Tests: exact cost including cache rates; unknown model priced at the dearest rate; fallback attempts all summed; prompt holds business details, corrections and the no-invented-prices rule; phones. Implement. Commit.

### Task 2: Agent turn
**Files:** `src/agent.js`, `src/demo-client.js`; test `tests/agent.test.js`
**Produces:** `runTurn({client, agent, corrections, history, text, now, onUsage, onLead}) -> {text, handoff}`
- [ ] Tests with a fake client: plain reply, lead saved, bad phone returns `is_error`, handoff, refusal, `schema_enforcement_failed` retried once without running tools, loop limit. Implement. Commit.

### Task 3: Storage and API
**Files:** `src/db.js`, `src/server.js`; test `tests/server.test.js`
**Produces:** `openDb(path)`, `createApp({db, client, password, demo}) -> http.Server`
- [ ] Tests: auth on every studio route, agent CRUD and validation, corrections reach the next prompt, isolation, cap, pause, 409, API error, leads, finance, public payload hides private fields, path traversal. Implement. Commit.

### Task 4: Web
**Files:** `public/{index,chat}.html`, `public/{app,chat,ui}.js`, `public/{studio,chat}.css`, `public/embed.js`; test `tests/e2e.mjs`
- [ ] E2E: login, create agent, test chat, correct an answer, open public page on a phone, leave a lead, see lead, see cost; no console errors. Implement. Commit.

### Task 5: README, review, push
- [ ] README with run and go-live steps. Fresh-eyes review of the branch. Fix, push, draft PR.
