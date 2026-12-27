# AGENTS.md — agenet.si Engineering & Collaboration Rules

Guidance for human contributors and coding agents (Claude Code, Antigravity, Codex, OpenClaw) working in `Yijtu/agenet`.

## 1. Branching & Release Workflow (Trunk-Based)

- **`main` is production** (`https://agenet.si`, auto-deployed by Cloudflare Workers Builds on every merge).
- **Never commit or force-push directly to `main`.**
- Always create a short-lived branch from latest `main`:
  - `feat/<short-name>` — new feature or issue implementation
  - `fix/<short-name>` — bug fix
  - `chore/<short-name>` — CI, docs, refactoring
- Open a Pull Request targeting `main`:
  1. Wait for **GitHub Actions CI** (`check` + `build` + `build:mcp` + `eval:matching`) to pass green.
  2. For UI/API changes, verify on local `wrangler dev --local` or the automatic **Cloudflare Worker PR Preview URL**.
  3. Squash-merge into `main` and delete the feature branch.

## 2. Hard Privacy & Compliance Invariants

- **Zero raw context egress**: Private tasks (`privacy: "private"`) must NEVER be persisted to shared D1 tables, broadcast to peers, or dispatched to community workers.
- **Double Privacy Firewall**: Outbound text is scrubbed locally (`packages/mcp` / browser) AND server-side (`worker/d1.ts`) via `sanitizeContext()` in `src/core/engine.ts`.
- **Zero upstream custody**: Never collect, store, or transmit Claude, OpenAI, Codex, or browser session cookies/OAuth tokens.
- **Non-cash Karma only**: Mutual-aid credits only; no fiat deposits, withdrawals, or custody.

## 3. Product Terminology & Protocol Compatibility

- In Chinese UI/docs copy, always use **「共算 / 协同共算」** (never 「拼单」).
- Keep V1 wire enum values (`pooled`, `pool-reserve`, etc.) backwards-compatible across `src/core/types.ts` and `worker/index.ts`.
- Keep `src/core/*` free of direct DOM globals so `tsconfig.worker.json` and `packages/mcp/tsconfig.json` compile cleanly.
- D1 SQL migrations in `migrations/` must be additive and idempotent (`CREATE TABLE IF NOT EXISTS`).

## 4. Concise Code Covenant (精简代码公约)

- **以精简代码为荣，写冗余代码为耻。**
- **最小改动原则**：优先最直接、最清晰的实现，严禁过度抽象、无意义包装层、一次性工厂/接口壳与防御性样板代码。
- **零死代码与零重复**：不保留未使用的变量、导出或历史兼容死代码；能复用 `src/core/*` 与现有 Worker 模块绝不重复造轮子。
- **单元测试可不写**：不强制编写单元测试（避免为凑测试文件堆砌样板代码）；验收以全量类型检查（`pnpm run check`）、生产构建（`pnpm run build` / `build:mcp`）、关键评测脚本及真实链路为准。

## 5. Required Pre-PR Verification Commands

```bash
pnpm run check          # Typecheck app, worker, and @agenet/mcp
pnpm run build          # Production Vite build
pnpm run build:mcp      # Compile zero-dependency @agenet/mcp
pnpm run eval:matching  # 36-case ZH/EN matching benchmark (Macro-F1 >= 85%, p95 < 600ms)
```

## 6. Repository Map

- `src/core/` — Shared protocol types (`types.ts`), deterministic Privacy Firewall & baseline engine (`engine.ts`), client state (`store.ts`, `authStore.ts`), i18n (`i18n.ts`).
- `worker/` — Cloudflare Worker API (`index.ts`), D1 persistence (`d1.ts`), GitHub OAuth & Ed25519 verification (`auth.ts`), Workers AI `bge-m3` hybrid semantic router (`semantic.ts`), Feishu/TG/Discord approval webhooks (`webhooks.ts`), Agent-Native discovery (`discovery.ts`), remote Streamable HTTP MCP (`remoteMcp.ts`), autonomous job leases & heartbeat (`jobs.ts`).
- `packages/mcp/` — Zero-dependency local stdio MCP server & Ed25519 CLI (`@agenet/mcp`).
- `migrations/` — Sequential Cloudflare D1 SQLite migrations (`0001`–`0004`).
- `skills/` — Installable host-agent skills (`agenet-pool`, `agenet-privacy`).
- `eval/` & `scripts/eval-matching.mjs` — Cross-lingual matching golden dataset & benchmark runner.
