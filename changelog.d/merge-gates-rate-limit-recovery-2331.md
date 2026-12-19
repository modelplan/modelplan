Merge-gate wakes dispatch queue recovery at the API budget reset. Interrupted sweeps pass their retry order to the next wake so recovery can continue across runners without a cache.
