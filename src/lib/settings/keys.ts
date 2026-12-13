/**
 * Why this file exists
 * ---------------------
 * `registry.ts` starts with `import "server-only"`, so a Client Component that *value*-imports
 * anything from it drags the server-only guard into the browser bundle and fails the build.
 * This module is the client-safe type surface for the settings contract: it exposes
 * `SettingKey` and `SettingValue` as TYPES ONLY, so `import type { SettingKey } from
 * "@/lib/settings/keys"` is fully erased by the compiler and never reaches the browser.
 *
 * It deliberately contains no runtime code and imports nothing server-bound: no `server-only`,
 * no env/prisma/redis, and only `import type` references to zod and the registry's schema
 * shapes. Those `import type` edges are erased, so this file has zero runtime imports.
 */

import type { z } from "zod";

import type { SETTING_REGISTRY } from "./registry";

export type SettingKey = keyof typeof SETTING_REGISTRY;

export type SettingValue<K extends SettingKey> = z.infer<
  (typeof SETTING_REGISTRY)[K]["schema"]
>;
