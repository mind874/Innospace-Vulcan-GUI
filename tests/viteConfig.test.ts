import { describe, expect, it } from "vitest";
import viteConfig from "../vite.config";

describe("vite packaging config", () => {
  it("uses relative asset paths for Electron file:// renderer loads", () => {
    expect(viteConfig.base).toBe("./");
    expect(viteConfig.build?.outDir).toBe("dist-renderer");
  });
});
