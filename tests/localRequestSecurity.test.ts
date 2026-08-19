// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { isTrustedLocalOrigin, localCorsOrigin, rejectCrossSiteMutation } from "../server/localRequestSecurity";

describe("local request security", () => {
  it("allows same-machine HTTP origins and non-browser requests", () => {
    expect(isTrustedLocalOrigin(undefined)).toBe(true);
    expect(isTrustedLocalOrigin("http://127.0.0.1:8787")).toBe(true);
    expect(isTrustedLocalOrigin("http://localhost:5173")).toBe(true);
    expect(isTrustedLocalOrigin("http://[::1]:8787")).toBe(true);
  });

  it("rejects deceptive or external origins", () => {
    expect(isTrustedLocalOrigin("https://example.com")).toBe(false);
    expect(isTrustedLocalOrigin("https://localhost.example.com")).toBe(false);
    expect(isTrustedLocalOrigin("https://127.0.0.1.example.com")).toBe(false);
    expect(isTrustedLocalOrigin("https://example.com/?next=http://127.0.0.1:8787")).toBe(false);
    expect(isTrustedLocalOrigin("null")).toBe(false);
  });

  it("returns a denied CORS decision for an external page", () => {
    const callback = vi.fn();
    localCorsOrigin("https://example.com", callback);
    expect(callback).toHaveBeenCalledWith(null, false);
  });

  it("blocks a cross-site mutation before it reaches an action endpoint", () => {
    const next = vi.fn();
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const req = {
      method: "POST",
      get: (name: string) => name.toLowerCase() === "origin" ? "https://example.com" : name.toLowerCase() === "sec-fetch-site" ? "cross-site" : undefined
    };
    const res = { status, json };

    rejectCrossSiteMutation(req as never, res as never, next);

    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: "已拒绝非本机页面发起的写请求。" });
    expect(next).not.toHaveBeenCalled();
  });

  it("allows same-origin writes and read-only cross-site requests", () => {
    const sameOriginNext = vi.fn();
    rejectCrossSiteMutation({
      method: "POST",
      get: (name: string) => name.toLowerCase() === "origin" ? "http://127.0.0.1:8787" : "same-origin"
    } as never, {} as never, sameOriginNext);
    expect(sameOriginNext).toHaveBeenCalledOnce();

    const readNext = vi.fn();
    rejectCrossSiteMutation({
      method: "GET",
      get: () => "https://example.com"
    } as never, {} as never, readNext);
    expect(readNext).toHaveBeenCalledOnce();
  });
});
