// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("ziniao route boundary", () => {
  it("exposes store startup only through the guarded session connector", () => {
    const serverSource = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");
    const clientSource = readFileSync(new URL("../src/api.ts", import.meta.url), "utf8");

    expect(serverSource).toContain('app.post("/api/ziniao/session/connect"');
    expect(serverSource).not.toContain('app.post("/api/ziniao/start-browser"');
    expect(serverSource).not.toContain("startStoreBrowser,");
    expect(clientSource).not.toContain("/api/ziniao/start-browser");
  });
});
