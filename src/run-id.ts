const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export function isRunId(value: unknown): value is string {
  return typeof value === "string" && uuidV4.test(value);
}
