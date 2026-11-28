#!/usr/bin/env node
// cogito replay <trace.json>: replay an Airlock Trace offline (lib/airlock/replay.ts).
import { register } from "tsx/esm/api";

register();
const { main } = await import("../lib/airlock/replay.ts");
process.exit(await main(process.argv.slice(2)));
