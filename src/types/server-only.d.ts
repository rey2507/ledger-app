/**
 * `server-only` ships no type declarations: it is a bundler marker, not an API.
 * This ambient declaration lets `tsc` resolve the side-effect import while the
 * real enforcement stays in the Next.js build and `scripts/architecture.mjs`.
 */
declare module "server-only";
