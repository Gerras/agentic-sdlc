export function canonicalScopePath(path: string, label: string): string {
  const normalized = path.replaceAll("\\", "/");
  if (normalized === ".") {
    return normalized;
  }
  const parts = normalized.split("/");
  if (
    normalized.includes(":") ||
    normalized.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(
      `${label} must be a repository-relative path without traversal: ${JSON.stringify(path)}.`,
    );
  }
  return normalized;
}

export function canonicalScope(scope: readonly string[], label: string): string[] {
  return [...new Set(scope.map((path) => canonicalScopePath(path, label)))].sort();
}

export function scopeContains(parent: string, path: string): boolean {
  return parent === "." || path === parent || path.startsWith(`${parent}/`);
}

export function scopesOverlap(left: string, right: string): boolean {
  return scopeContains(left, right) || scopeContains(right, left);
}
