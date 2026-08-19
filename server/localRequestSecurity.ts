import type { NextFunction, Request, Response } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isTrustedLocalOrigin(origin?: string | null) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function localCorsOrigin(origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) {
  callback(null, isTrustedLocalOrigin(origin));
}

export function rejectCrossSiteMutation(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const origin = req.get("origin");
  const fetchSite = String(req.get("sec-fetch-site") || "").toLowerCase();
  if ((origin && !isTrustedLocalOrigin(origin)) || fetchSite === "cross-site") {
    res.status(403).json({ error: "已拒绝非本机页面发起的写请求。" });
    return;
  }

  next();
}
