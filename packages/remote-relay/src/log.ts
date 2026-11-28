export function log(
  reason: "register" | "unregister" | "replace" | "quota",
  id: string,
  ip: string | undefined,
  bytes?: number,
): void {
  process.stdout.write(
    `${JSON.stringify({ id, ip, time: new Date().toISOString(), bytes, reason })}\n`,
  );
}

/** Opt-in diagnostics; callers pass only explicit non-secret metadata. */
export function debug(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.CODEXHOST_RELAY_DEBUG !== "1") return;
  process.stdout.write(`${JSON.stringify({ level: "debug", time: new Date().toISOString(), event, ...fields })}\n`);
}

/** Avoid logging arbitrary exception messages which can contain credentials or URLs. */
export function errorFields(error: unknown): Record<string, unknown> {
  const e = error as NodeJS.ErrnoException | undefined;
  return { errorName: error instanceof Error ? error.name : "unknown", code: e?.code, syscall: e?.syscall };
}
