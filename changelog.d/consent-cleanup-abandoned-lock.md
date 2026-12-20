Consent cleanup can resume after a reader or an earlier engine exits while holding a cache lock. Cleanup stays pending while a live writer holds the lock.
