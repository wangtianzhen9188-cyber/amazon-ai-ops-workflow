import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataRoot, distRoot, projectRoot, resolveDataPath } from "../server/paths";

describe("project storage paths", () => {
  it("anchors default storage to the project instead of the current working directory", () => {
    expect(path.isAbsolute(projectRoot)).toBe(true);
    expect(dataRoot).toBe(path.join(projectRoot, "data"));
    expect(distRoot).toBe(path.join(projectRoot, "dist"));
  });

  it("builds Amazon run paths below the shared data root", () => {
    expect(resolveDataPath("amazon-runs", "run-1", "downloads"))
      .toBe(path.join(dataRoot, "amazon-runs", "run-1", "downloads"));
  });
});
