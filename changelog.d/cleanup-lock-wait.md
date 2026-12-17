An owed erase now waits a short, bounded time for the quota-history and ledger locks instead of giving up at the first contention, so a retried cleanup no longer loses to the engine's own writers.
