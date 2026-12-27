import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

export type EventType =
  | "run_start"
  | "run_resume"
  | "plan"
  | "plan_invalid"
  | "dispatch"
  | "tool_call"
  | "worker_result"
  | "review"
  | "budget"
  | "role_error"
  | "item_end"
  | "run_end";

export interface LogEvent {
  seq: number;
  ts: number;
  type: EventType;
  itemId?: string;
  data: Record<string, unknown>;
}

export interface ReadResult {
  events: LogEvent[];
  unreadable: number;
}

function parseLine(line: string): LogEvent | undefined {
  try {
    const v: unknown = JSON.parse(line);
    if (typeof v !== "object" || v === null) return undefined;
    const e = v as Record<string, unknown>;
    if (typeof e.seq !== "number" || typeof e.type !== "string") return undefined;
    if (typeof e.data !== "object" || e.data === null) return undefined;
    return e as unknown as LogEvent;
  } catch {
    return undefined;
  }
}

// Read a JSONL run log. A torn or garbled line is counted and skipped, never trusted.
export function readLog(path: string): ReadResult {
  if (!existsSync(path)) return { events: [], unreadable: 0 };
  const events: LogEvent[] = [];
  let unreadable = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    const e = parseLine(line);
    if (e) events.push(e);
    else unreadable += 1;
  }
  return { events, unreadable };
}

// Append-only writer: one JSON line per event, flushed to disk before append returns.
export class RunLog {
  private fd: number;
  private seq: number;

  constructor(
    path: string,
    private readonly now: () => number = Date.now,
  ) {
    const prior = readLog(path).events;
    this.seq = prior.reduce((m, e) => Math.max(m, e.seq), 0);
    const needsNewline = existsSync(path) && !readFileSync(path, "utf8").endsWith("\n");
    this.fd = openSync(path, "a", 0o600);
    if (needsNewline) writeSync(this.fd, "\n");
  }

  append(type: EventType, data: Record<string, unknown>, itemId?: string): void {
    this.seq += 1;
    const event: LogEvent = { seq: this.seq, ts: this.now(), type, data };
    if (itemId !== undefined) event.itemId = itemId;
    writeSync(this.fd, `${JSON.stringify(event)}\n`);
    fsyncSync(this.fd);
  }

  close(): void {
    closeSync(this.fd);
  }
}
