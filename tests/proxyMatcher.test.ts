import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { config } from "@/proxy";

const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);

describe("proxy matcher", () => {
  it("never sends a public file to the login page", () => {
    const files = readdirSync("public", { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath}/${entry.name}`.replace(/^public/, ""));
    expect(files).toContain("/theme-init.js");
    expect(files.filter(matches)).toEqual([]);
    expect(matches("/opengraph-image")).toBe(false);
  });

  it("still guards pages", () => {
    for (const path of ["/editor", "/s/token", "/login", "/offline"]) {
      expect(matches(path)).toBe(true);
    }
  });
});
