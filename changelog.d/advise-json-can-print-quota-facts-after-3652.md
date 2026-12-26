When you withdraw a reader while `modelplan advise --json` is waiting for the advice-state lock, the command leaves that reader’s quota events out of the output and skips saving them.
