/** Shared shape of the login form's action state (kept out of the "use server" module,
 * which may only export async functions). */
export type LoginState = { readonly error: string };
