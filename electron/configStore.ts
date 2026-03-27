import fs from "node:fs/promises";
import path from "node:path";
import { defaultConfig } from "@shared/defaults";
import { standConfigLoadSchema, standConfigSchema } from "@shared/schema";
import type { StandConfig } from "@shared/types";

function cloneDefaultConfig(): StandConfig {
  return JSON.parse(JSON.stringify(defaultConfig)) as StandConfig;
}

export interface ConfigLoadResult {
  config: StandConfig;
  warning: string | null;
}

export class ConfigStore {
  private readonly configFilePath: string;

  constructor(baseDir: string) {
    this.configFilePath = path.join(baseDir, "stand-config.json");
  }

  async load(): Promise<ConfigLoadResult> {
    try {
      const raw = await fs.readFile(this.configFilePath, "utf-8");
      const parsed = standConfigLoadSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return {
          config: cloneDefaultConfig(),
          warning: `Config file is invalid and was left unchanged: ${this.configFilePath}`
        };
      }
      return { config: parsed.data, warning: null };
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === "ENOENT") {
        return { config: cloneDefaultConfig(), warning: null };
      }
      return {
        config: cloneDefaultConfig(),
        warning: `Config file could not be read and was left unchanged: ${this.configFilePath}`
      };
    }
  }

  async save(config: StandConfig): Promise<void> {
    const valid = standConfigSchema.parse(config);
    await fs.mkdir(path.dirname(this.configFilePath), { recursive: true });
    await fs.writeFile(this.configFilePath, JSON.stringify(valid, null, 2), "utf-8");
  }
}
