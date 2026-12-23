// Structural type for a zod schema, so this workspace does not need its own
// zod dependency: every schema comes from @twiggy/contracts.
export interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } };
}
