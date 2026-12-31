// SPDX-License-Identifier: MIT
import { writeSync } from 'node:fs';

// CI allows up to five minutes each for the test and after hooks, plus teardown.
// A blocked worker cannot run Playwright's own timeout or respond to stop().
const attemptLimit = 12 * 60_000;

export default class ShardReporter {
  active = new Map();

  onTestBegin(test, result) {
    const name = test.titlePath().filter(Boolean).join(' › ');
    const attempt = `${name} (attempt ${result.retry + 1})`;
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const running = () => console.log(`\nRunning ${attempt} after ${elapsed()} ms`);
    running();
    const heartbeat = setInterval(running, 30_000);
    const deadline = setTimeout(() => {
      writeSync(2, `\nTimed out ${attempt} after ${elapsed()} ms (shard attempt limit)\n`);
      process.exit(1);
    }, attemptLimit);
    this.active.set(result, { heartbeat, deadline, attempt, elapsed });
  }

  onTestEnd(test, result) {
    const active = this.active.get(result);
    if (!active) return;
    clearInterval(active.heartbeat);
    clearTimeout(active.deadline);
    this.active.delete(result);
    console.log(`\n${result.status} ${active.attempt} after ${active.elapsed()} ms`);
  }

  onEnd() {
    for (const { heartbeat, deadline } of this.active.values()) {
      clearInterval(heartbeat);
      clearTimeout(deadline);
    }
    this.active.clear();
  }
}
