export function paginate(query: unknown, max = 100) {
  const qy = (query ?? {}) as Record<string, string | undefined>;
  const count = Number(qy.count ?? qy.limit ?? 25);
  const skip = Number(qy.skip ?? qy.offset ?? 0);
  return {
    limit: Number.isInteger(count) && count > 0 ? Math.min(count, max) : 25,
    skip: Number.isInteger(skip) && skip >= 0 ? skip : 0,
  };
}

export const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** JSON safe to embed inside a <script> tag. */
export const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
