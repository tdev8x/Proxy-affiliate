import type { z } from "zod";

import type { SETTING_REGISTRY } from "./registry";

export type SettingKey = keyof typeof SETTING_REGISTRY;

export type SettingValue<K extends SettingKey> = z.infer<
  (typeof SETTING_REGISTRY)[K]["schema"]
>;
