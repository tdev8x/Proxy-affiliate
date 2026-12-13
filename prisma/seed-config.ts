// Shared seed constants for the two prisma entry points (seed.ts and
// reset-password.ts). Both scripts must agree on these values, but importing seed.ts to
// reuse them would execute the seed itself. Keeping them in this small, side-effect-free
// module lets either entry point import one definition instead of restating it.

/** bcrypt cost factor used whenever the seed or the reset script hashes a password. */
export const BCRYPT_SALT_ROUNDS = 12;

/** Minimum accepted ADMIN_SEED_PASSWORD length; enforced identically by both scripts. */
export const MIN_SEED_PASSWORD_LENGTH = 12;
