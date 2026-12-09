# AI GitHub Reviewer - Agent Documentation

## Project Overview

AI-powered code reviewer that automatically reviews GitHub pull requests using configurable LLM providers. Uses polling (PAT-based) instead of webhooks due to organizational restrictions.

**Architecture:** Event-driven, Hexagonal (Ports & Adapters), Clean Architecture
**Language:** TypeScript (Node.js)
**Database:** PostgreSQL with Sequelize ORM
**Framework:** Express.js (minimal, only for HTTP endpoints)

---

## Architecture Principles

1. **Event-Driven:** Scheduler only publishes events; never calls review logic directly
2. **Hexagonal:** All external dependencies behind interfaces (ports)
3. **Functional where possible:** Prefer functions over classes except where required
4. **Dependency Injection:** All dependencies injected, never imported directly
5. **Loose Coupling:** Event Bus allows swapping any component without affecting others

---

## Project Structure

```
src/
├── config/                          # Environment configuration
│   ├── types.ts                     # Config interfaces
│   └── index.ts                     # loadConfig() function
│
├── shared/
│   ├── types/                      # Shared interfaces (ports)
│   │   ├── logger.ts               # Logger interface
│   │   ├── clock.ts                # Clock interface
│   │   ├── uuid.ts                 # UUIDGenerator interface
│   │   └── errors.ts               # Custom error types
│   └── utils/                       # Shared utilities
│       ├── logger.ts               # StructuredLogger implementation
│       ├── clock.ts                # SystemClock implementation
│       └── uuid.ts                 # UUIDAdapter implementation
│
├── modules/
│   ├── events/                     # Event Bus module
│   │   ├── application/
│   │   │   ├── types.ts           # Domain event types
│   │   │   └── eventBus.ts        # EventBus interface
│   │   └── infrastructure/
│   │       └── inMemoryEventBus.ts # In-memory implementation
│   │
│   ├── github/                     # GitHub module
│   │   ├── domain/
│   │   │   ├── githubEntities.ts  # GitHub domain entities
│   │   │   └── reviewHistory.ts   # ReviewHistoryEntry (prior feedback)
│   │   ├── application/
│   │   │   ├── githubClient.ts    # GitHubClient interface (port)
│   │   │   └── index.ts
│   │   └── infrastructure/
│   │       └── octokitGitHubClient.ts # Octokit adapter
│   │
│   ├── ai/                         # AI module
│   │   ├── application/
│   │   │   ├── aiTypes.ts         # AI types (AIReviewResult, PRDetails)
│   │   │   ├── aiProvider.ts      # AIProvider interface (port)
│   │   │   ├── promptBuilder.ts   # Review prompt construction
│   │   │   └── index.ts
│   │   └── infrastructure/
│   │       ├── baseAIProvider.ts  # Common AI logic
│   │       ├── minimaxAIProvider.ts
│   │       ├── groqAIProvider.ts
│   │       ├── openAIProvider.ts
│   │       └── aiFactory.ts        # Factory to create AI providers
│   │
│   ├── review/                     # Review module
│   │   ├── domain/
│   │   │   ├── reviewedPR.ts      # ReviewedPR entity
│   │   │   ├── scorer.ts          # Scoring logic (80% threshold)
│   │   │   ├── fileFilter.ts      # File filtering (ignore binaries, locks)
│   │   │   └── feedbackDedupe.ts  # Suppress restated still-open findings
│   │   ├── application/
│   │   │   ├── reviewRepository.ts # ReviewRepository interface (port)
│   │   │   ├── reviewContextBuilder.ts # Prior feedback + current-code context
│   │   │   ├── reviewPipeline.ts   # Review orchestration pipeline
│   │   │   └── index.ts
│   │   └── infrastructure/
│   │       └── sequelizeReviewRepository.ts # PostgreSQL adapter
│   │
│   └── scheduler/                  # Scheduler module
│       └── application/
│           └── schedulerService.ts # Polls GitHub, publishes events
│
├── database/
│   ├── sequelize.ts               # Sequelize instance management
│   └── models/
│       ├── index.ts
│       └── reviewedPR.ts          # Sequelize model for reviewed_prs
│
├── bootstrap/
│   └── express.ts                  # Express app setup
│
└── index.ts                        # Entry point (DI wiring)
```

---

## Event Flow

```
┌─────────────────────────────────────────────────────────────────┐
│                        Scheduler                                 │
│  - Runs every POLL_INTERVAL seconds                             │
│  - Fetches PRs where user is requested reviewer                 │
│  - Checks if PR already reviewed (by headSha)                   │
│  - Publishes ReviewRequested event                              │
└─────────────────────────────────────────────────────────────────┘
                              │
                              │ ReviewRequested Event
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                         Event Bus                                │
│  - In-memory implementation                                     │
│  - publish(event) → all subscribers notified                     │
│  - Swappable with Kafka/RabbitMQ/Redis Streams                 │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      Review Pipeline                             │
│  1. Fetch PR details from GitHub                                │
│  2. Fetch changed files                                         │
│  3. Filter files (ignore binaries, locks, dist, etc.)           │
│  4. Fetch review history (all reviewers + PR author)            │
│  5. Pin current code at head SHA to referenced files            │
│  6. Build context (dedupe, prioritise, budget)                  │
│  7. Build review prompt (diff + history + untrusted guard)      │
│  8. Call AI provider (Minimax/Gemini/OpenRouter/Groq/DeepSeek/OpenAI) │
│  9. Parse AI response (issues + previousFeedback)               │
│  10. Decide (APPROVE if score >= 80, else REQUEST_CHANGES)      │
│  11. Map to GitHub event (see Decision Mapping below)           │
│  12. Post review (score hidden if score < threshold)            │
│  13. Persist review state                                       │
│  14. Publish ReviewCompleted/Failed event                       │
└─────────────────────────────────────────────────────────────────┘
```

---

## Domain Events

```typescript
// ReviewRequestedEvent - Published by Scheduler
{
  type: 'ReviewRequested',
  payload: {
    correlationId: string,
    repository: string,       // "owner/repo"
    prNumber: number,
    prTitle: string,
    prBody: string | null,
    author: string,
    baseBranch: string,
    headBranch: string,
    headSha: string,
    requestedAt: string
  }
}

// ReviewCompletedEvent - Published by Review Pipeline
{
  type: 'ReviewCompleted',
  payload: {
    correlationId: string,
    repository: string,
    prNumber: number,
    decision: 'APPROVE' | 'REQUEST_CHANGES',  // Scoring decision (may differ from GitHub event)
    score: number,                            // Raw AI score
    commentsCount: number,
    completedAt: string
  }
}

// ReviewFailedEvent - Published by Review Pipeline
{
  type: 'ReviewFailed',
  payload: {
    correlationId: string,
    repository: string,
    prNumber: number,
    error: string,
    failedAt: string
  }
}
```

---

## Decision Mapping

The pipeline converts the raw scoring decision into a GitHub review `event` and a body status label. Two rules apply:

**Event rule** (only when scorer decision is `REQUEST_CHANGES`):
- `COMMENT` — no critical issues
- `REQUEST_CHANGES` — has a critical issue (severity `critical`) or `aiResult.security !== null`

**Score-hide rule** (independent of event):
- Body omits the `**Score:** N/100` line when `aiResult.score < SKIP_REVIEW_BELOW_SCORE` (default 70), regardless of event type or criticality.

| Score band | Scorer decision | Critical? | GitHub `event` | Body `Status:` label | Show score? |
|------------|-----------------|-----------|----------------|----------------------|-------------|
| `< SKIP_REVIEW_BELOW_SCORE` | REQUEST_CHANGES | no | `COMMENT` | `Suggestions` | **No** |
| `< SKIP_REVIEW_BELOW_SCORE` | REQUEST_CHANGES | yes | `REQUEST_CHANGES` | `Changes Requested` | **No** |
| `70-79` (above hide threshold) | REQUEST_CHANGES | no | `COMMENT` | `Suggestions` | Yes |
| `70-79` | REQUEST_CHANGES | yes | `REQUEST_CHANGES` | `Changes Requested` | Yes |
| `≥ APPROVAL_THRESHOLD` | APPROVE | any | `APPROVE` | `Approved` | Yes |
| `≥ APPROVAL_THRESHOLD` | REQUEST_CHANGES (AI override) | no | `COMMENT` | `Suggestions` | Yes |
| `≥ APPROVAL_THRESHOLD` | REQUEST_CHANGES (AI override) | yes | `REQUEST_CHANGES` | `Changes Requested` | Yes |

The body never contains the literal token `REQUEST_CHANGES` — the header shows the soft `Suggestions` / `Changes Requested` label and the verdict section uses neutral phrasing (`Suggestions are provided above for consideration.`). Only the GitHub `event` enum value (which the API requires) uses `REQUEST_CHANGES` when truly blocking the PR.

The `ReviewCompletedEvent.decision` field reflects the **scoring** decision, not the GitHub event. Subscribers comparing scores to `APPROVAL_THRESHOLD` see the raw decision; if you need to know whether GitHub was blocked, inspect `event` separately.

---

---

## Review History (Iterative Re-review)

Re-reviews include feedback from **everyone** — human reviewers, the PR author and the AI itself. The AI's own comments are a particularly important subset, never the exclusive source.

### Sources collected per review

| Source | GitHub endpoint | Purpose |
|--------|-----------------|---------|
| Review bodies | `pulls.listReviews` | Overall review feedback + review state |
| Inline review comments | `pulls.listReviewComments` | Feedback on specific lines |
| Inline replies | `pulls.listReviewComments` (`in_reply_to_id`) | Discussion and final decisions |
| PR conversation comments | `issues.listComments` | Broader implementation decisions |

`ReviewHistoryEntry` carries a stable identity: `kind` + `id` (→ reference `inline:1234`), `threadId`, `author`, `path`, `line`/`originalLine`, `outdated`, `reviewId`, `state`, body and `updatedAt`. The reference survives force pushes, so feedback stays comparable across reviews.

### Context building (`review/application/reviewContextBuilder.ts`)

1. Deduplicate by `kind:id`.
2. Group inline replies under their thread root; link threads to the review body that produced them.
3. Drop noise (`/lgtm`, `+1`, HTML-comment-only bodies).
4. Prioritise: feedback on files changed since the last reviewed SHA → threads with replies → `outdated` anchors → the AI's own feedback → recency.
5. Bound the context to `MAX_CONTEXT_CHARS` (5400) with an explicit omission marker.
6. Pin the **current code at head SHA** for up to 3 referenced files, in a line-numbered window around the commented line.
7. A history failure never fails the review — it degrades to `[Prior feedback unavailable: …]`.

### Feedback states

The AI must classify every prior item as exactly one of:

| State | Meaning |
|-------|---------|
| `addressed` | Current code demonstrates the feedback was implemented |
| `still_open` | Current code still exhibits the reported problem |
| `cannot_verify` | Evidence is insufficient (missing file, truncated context, …) |

GitHub's `resolved` thread state is **not** treated as correctness, and `outdated` threads are re-evaluated against the pinned code window. Results are returned in `AIReviewResult.previousFeedback` (`FeedbackAssessment[]`) and rendered as the `### 🧭 Previous Feedback` table using the neutral labels `Addressed` / `Still open` / `Cannot verify` — never the literal `REQUEST_CHANGES` token.

New inline comments that match a `still_open` finding on the same file and line (≥40% token overlap) are suppressed by `review/domain/feedbackDedupe.ts`, so re-reviews do not repeat themselves.

## Ports (Interfaces)

All external dependencies are abstracted behind interfaces:

| Port | Purpose | Implementation |
|------|---------|----------------|
| `Logger` | Structured logging | `StructuredLogger` |
| `Clock` | Time access | `SystemClock` |
| `UUIDGenerator` | ID generation | `UUIDAdapter` |
| `EventBus` | Event publishing | `InMemoryEventBus` |
| `GitHubClient` | GitHub API | `OctokitGitHubClient` |
| `AIProvider` | AI inference | `MinimaxAIProvider`, `GroqAIProvider`, `DeepSeekAIProvider`, `OpenAIProvider` |
| `ReviewRepository` | Review persistence | `SequelizeReviewRepository` |

---

## AI Providers

Six AI providers supported via adapter pattern:

### Minimax
- Endpoint: `https://api.minimax.io/v1/chat/completions` (configurable via `MINIMAX_API_ENDPOINT`)
- Model: `MiniMax-M3`, `MiniMax-Text-01`, `MiniMax-M2.7` (configurable via `MINIMAX_MODEL`)
- Auth: Bearer token (`sk-cp...` Token Plan or standard API key)

### Groq (Recommended - Free Tier)
- Endpoint: `https://api.groq.com/openai/v1/chat/completions`
- Model: `llama-3.1-8b-instant`
- Auth: Bearer token
- Free tier available

### DeepSeek
- Endpoint: `https://api.deepseek.com/chat/completions` (configurable via `DEEPSEEK_API_ENDPOINT`)
- Model: `deepseek-flash` (fast/cheap, default) or `deepseek-v4-pro` (deeper reasoning), configurable via `DEEPSEEK_MODEL`
- Auth: Bearer token (`DEEPSEEK_API_KEY`)
- OpenAI-compatible; JSON Output via `response_format: { type: 'json_object' }` (needs the word "json" + a schema example in the prompt — `promptBuilder` provides both)
- Thinking mode is **disabled by default** for fast structured reviews; enable with `DEEPSEEK_THINKING=enabled` (chain-of-thought in `reasoning_content`, `temperature` is ignored, response-token floor is raised to 8192)

### OpenAI
- Endpoint: `https://api.openai.com/v1/chat/completions`
- Model: `gpt-4o-mini` (configurable)
- Auth: Bearer token

---

## File Filtering

The `FileFilter` ignores the following:

| Pattern | Examples |
|---------|----------|
| Lock files | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml` |
| Binary files | `*.png`, `*.jpg`, `*.pdf`, `*.zip` |
| Build output | `dist/`, `build/`, `out/`, `target/` |
| Dependencies | `node_modules/`, `vendor/`, `bower_components/` |
| Generated | `*.pyc`, `*.class`, `*.o` |
| Hidden files | `.*` (except `.gitignore`) |

---

## Configuration

All configuration via environment variables:

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `GITHUB_PAT` | Yes | - | GitHub Personal Access Token |
| `GITHUB_USERNAME` | Yes | - | GitHub username to monitor |
| `LLM_PROVIDER` | Yes | `minimax` | `minimax`, `gemini`, `openrouter`, `groq`, `deepseek`, or `openai` |
| `GROQ_API_KEY` | For Groq | - | Groq API key |
| `DEEPSEEK_API_KEY` | For DeepSeek | - | DeepSeek API key |
| `DEEPSEEK_MODEL` | No | `deepseek-flash` | DeepSeek model (`deepseek-flash`, `deepseek-v4-pro`) |
| `DEEPSEEK_API_ENDPOINT` | No | `https://api.deepseek.com/chat/completions` | DeepSeek chat completions endpoint |
| `DEEPSEEK_THINKING` | No | `disabled` | `enabled` or `disabled` — DeepSeek chain-of-thought mode |
| `MINIMAX_API_KEY` | For Minimax | - | MiniMax API key |
| `OPENAI_API_KEY` | For OpenAI | - | OpenAI API key |
| `DATABASE_URL` | Yes | - | PostgreSQL connection string |
| `POLL_INTERVAL` | No | `60` | Polling interval in seconds (1-3600) |
| `APPROVAL_THRESHOLD` | No | `80` | Score threshold for approval (0-100) |
| `SKIP_REVIEW_BELOW_SCORE` | No | `70` | Hide the score line in the review body when score is below this value (0-100). The review is still posted; only the score is omitted. |
| `REPOSITORIES` | No | - | List of repos to monitor (one per line, format: `owner/repo`) |
| `PORT` | No | `3000` | HTTP server port |
| `NODE_ENV` | No | `development` | Environment |

---

## Database Schema

### reviewed_prs Table

```sql
CREATE TABLE reviewed_prs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository VARCHAR(500) NOT NULL,
  pr_number INTEGER NOT NULL,
  head_sha VARCHAR(100) NOT NULL,
  reviewed_at TIMESTAMP NOT NULL,
  UNIQUE (repository, pr_number, head_sha)
);

CREATE INDEX idx_reviewed_prs_repo_pr ON reviewed_prs (repository, pr_number);
```

The `head_sha` is used to detect if a PR needs re-review after new commits.

---

## Adding a New AI Provider

1. Create adapter in `src/modules/ai/infrastructure/`:

```typescript
// src/modules/ai/infrastructure/newAIProvider.ts
import { BaseAIProvider } from './baseAIProvider';
import { Logger } from '../../../shared/types/logger';

export class NewAIProvider extends BaseAIProvider {
  protected nameValue = 'newai';
  protected endpoint = 'https://api.newai.com/v1/chat/completions';
  protected model = 'model-name';

  constructor(apiKey: string, logger: Logger) {
    super(apiKey, logger);
  }

  buildRequestBody(prompt: string): object {
    return {
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
    };
  }

  parseResponse(response: any) {
    const content = response.choices?.[0]?.message?.content;
    return this.parseAIReviewResponse(content);
  }
}
```

2. Update `aiFactory.ts`:

```typescript
import { NewAIProvider } from './newAIProvider';

export function createAIProvider(config: AIConfig, logger: Logger): AIProvider {
  switch (config.provider) {
    case 'newai':
      return new NewAIProvider(config.newaiApiKey, logger);
    // ... other cases
  }
}
```

3. Add to config validation in `src/config/index.ts`:

```typescript
// Add to REPOSITORIES parsing
if (!['minimax', 'groq', 'openai', 'newai'].includes(llmProvider)) {
  throw new ValidationError(`Invalid LLM_PROVIDER: ${llmProvider}`);
}
```

---

## Adding Event Bus Implementation (e.g., Kafka)

1. Create `src/modules/events/infrastructure/kafkaEventBus.ts`:

```typescript
import { EventBus, EventHandler } from '../application/eventBus';
import { DomainEvent } from '../application/types';
import { Logger } from '../../../shared/types/logger';

export class KafkaEventBus implements EventBus {
  async publish<T extends DomainEvent>(event: T): Promise<void> {
    // Kafka publish logic
  }

  async subscribe<T extends DomainEvent>(
    eventType: string,
    handler: EventHandler<T>
  ): Promise<() => Promise<void>> {
    // Kafka subscribe logic
    return async () => { /* unsubscribe */ };
  }

  async unsubscribe(eventType: string): Promise<void> {
    // Kafka unsubscribe logic
  }

  async clearAll(): Promise<void> {
    // Clear all subscriptions
  }
}
```

2. Update `src/index.ts` to use `KafkaEventBus` instead of `InMemoryEventBus`.

---

## Testing

### Running Tests

```bash
npm test                    # Run all tests
npm run test:coverage       # Run with coverage
```

### Writing Tests

Tests should mock all external dependencies:

```typescript
// Example: Testing ReviewPipeline with mocks
const mockGitHubClient = {
  getPullRequest: jest.fn().mockResolvedValue(mockPR),
  getPullRequestFiles: jest.fn().mockResolvedValue(mockFiles),
  createReview: jest.fn().mockResolvedValue({ id: 1 }),
};

const mockAIProvider = {
  generateReview: jest.fn().mockResolvedValue({
    score: 85,
    summary: 'Good PR',
    comments: [],
  }),
  name: () => 'mock',
};

const mockEventBus = {
  publish: jest.fn(),
  subscribe: jest.fn().mockResolvedValue(jest.fn()),
};

const mockRepository = {
  create: jest.fn(),
  hasBeenReviewedWithSameSHA: jest.fn().mockResolvedValue(false),
};
```

---

## Common Tasks

### Force Re-review of a PR

Delete the corresponding row from `reviewed_prs` table:

```sql
DELETE FROM reviewed_prs WHERE repository = 'owner/repo' AND pr_number = 123;
```

### Change Approval Threshold

Set `APPROVAL_THRESHOLD=70` in environment or `.env` file.

### Monitor Multiple Repositories

Add to `REPOSITORIES` in `.env`:

```
owner/repo-one
owner/repo-two
owner/repo-three
```

---

## Docker Commands

```bash
# Start application
docker-compose up -d

# View logs
docker-compose logs -f ai-reviewer

# Stop application
docker-compose down

# Rebuild after code changes
docker-compose up -d --build
```

---

## Environment Examples

### Development
```bash
NODE_ENV=development
PORT=3000
GITHUB_PAT=ghp_xxxxxxxxxxxxx
GITHUB_USERNAME=myusername
LLM_PROVIDER=groq
GROQ_API_KEY=gsk_xxxxxxxxxxxxx
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_reviewer
POLL_INTERVAL=60
APPROVAL_THRESHOLD=80
```

### Production (Docker)
```bash
NODE_ENV=production
PORT=3000
GITHUB_PAT=ghp_xxxxxxxxxxxxx
GITHUB_USERNAME=myusername
LLM_PROVIDER=groq
GROQ_API_KEY=gsk_xxxxxxxxxxxxx
DATABASE_URL=postgresql://postgres:postgres@postgres:5432/ai_reviewer
POLL_INTERVAL=300
APPROVAL_THRESHOLD=80
```

---

## Troubleshooting

### "No handlers subscribed for event" Warning
- The `ReviewPipeline` subscription may have failed
- Check that `reviewPipeline.subscribe(eventBus)` is called in `index.ts`

### Rate Limit Errors
- GitHub API rate limit is 5000 requests/hour
- The `OctokitGitHubClient` has built-in retry with exponential backoff
- Reduce `POLL_INTERVAL` if hitting limits

### AI Provider Errors
- Check API key is correct
- Verify endpoint is accessible
- Check AI provider's rate limits

### Database Connection Issues
- Ensure PostgreSQL is running
- Verify `DATABASE_URL` is correct
- Check Docker network if using docker-compose

---

## Running the Application

### Docker Compose

```bash
docker compose up -d              # Start (background)
docker compose down               # Stop
docker compose logs -f ai-reviewer # Tail logs
```

### Makefile Shortcuts

```bash
make up       # docker compose up -d
make down     # docker compose down
make logs     # docker compose logs -f ai-reviewer
make logs_200 # docker compose logs --tail=200 -f ai-reviewer
make restart  # down && up
```

### Systemd User Service (Auto-start on Login)

Save as `~/.config/systemd/user/ai-reviewer.service`:

```ini
[Unit]
Description=AI GitHub Reviewer
After=docker.service

[Service]
WorkingDirectory=/home/cx060/Documents/ai-reviewer
ExecStart=/usr/bin/docker compose up
ExecStop=/usr/bin/docker compose down
Restart=on-failure

[Install]
WantedBy=default.target
```

Enable and manage:

```bash
systemctl --user daemon-reload
systemctl --user enable ai-reviewer   # auto-start on login
systemctl --user start ai-reviewer    # start now
systemctl --user stop ai-reviewer     # stop now
systemctl --user status ai-reviewer   # check status
journalctl --user -u ai-reviewer -f   # tail logs
```
