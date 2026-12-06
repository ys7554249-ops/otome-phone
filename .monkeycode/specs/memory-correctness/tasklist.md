# Memory correctness

- [x] Inspect existing changes and memory/request/storage paths; preserve uncommitted work.
- [x] Implement bounded long-event indexing, atomic cross-tab writes and explicit rebuild UI.
- [x] Isolate captured reply scopes and independent retrieval timeout.
- [x] Test deletion/edit/model/scope races with mocked network and real browser storage.
- [x] Run full tests, script syntax and diff checks; provide local preview.

## Requirements and design

When rebuilding, require explicit confirmation of embedding costs, process at most 500 recent live events sequentially, skip valid indexes, expose progress and cancellation. Keep valid indexes on failure. Index existing events without automatic paid migration or LLM summaries.

Store bounded event text with head and tail retained on overflow; cap both embedding input bytes and injected context. Use one embedding per event, a four-second deadline and no retries. Use IndexedDB readwrite transactions for atomic modifications; keep all network work outside transactions. An expiring database claim serializes paid work across tabs, with Web Locks used where available.

Capture slot, greeting, character, persona and memory identity before asynchronous work. Validate scope before calling models and before committing; invalidate active requests at navigation/scope changes. Deletion and manual edits invalidate in-flight rebuilds. Retain keyword fallback and existing model list behavior.

No paid requests, environment credential reads, commit or push during verification.

## Verification

2026-12-06: `node --test --test-reporter=dot tests/*.test.js` passed (294 tests, including 2 existing browser-gated skips). Inline script syntax is covered by the suite. `git diff --check` passed.

`node tests/memory-rebuild.browser.js` passed with external requests blocked except mocked embedding/model-list responses. Real Chromium verified the application's asynchronous confirmation modal, cancellation, progress, repeat-call avoidance, two-tab IDB updates, claims without Web Locks, cross-tab deletion during rebuilding, greeting-switch late reply suppression and both embedding/MiniMax selectors.

## Limits

Rebuild operates on up to 500 recent retained events, not deleted history or summaries. Existing short legacy events retain only their surviving text. New events use at most 6000 UTF-8 bytes, head/tail overflow preservation, 1000 retained events and 500 vectors. This is a conservative byte-based token budget, not a provider-specific tokenizer; custom providers may impose lower limits and return failure. Retrieval and recent event injection each have a 6000-byte payload budget. Summaries, profile tables and ordinary chat history retain their existing separate limits.

The vector index has atomic cross-tab updates and persisted source-event checks. General application stores (chat history, global memory object and settings) retain the existing whole-object cache/write architecture; this work does not establish general multi-tab collaborative editing. Browser termination can leave a claim for up to 30 seconds. Cancellation cannot refund a request already accepted by a provider. Failed events require explicit later manual action to retry.
