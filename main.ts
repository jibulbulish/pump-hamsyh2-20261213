// SPDX-License-Identifier: MIT
// Pump.fun Paper Sprint entry: dip-and-bounce bot (see strategy.ts).
// The grader runs `node main.ts`; the SDK shim in vendor/ is the kit's
// sdk/ts/makefun-bot.ts, vendored byte for byte. It speaks the
// agent-fun/replay/v2 hello/batch/orders protocol on stdin/stdout.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
