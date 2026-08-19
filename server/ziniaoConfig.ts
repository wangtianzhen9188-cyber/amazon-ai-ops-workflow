import type { PublicZiniaoConfig, ZiniaoConfig } from "./types";

export const defaultZiniaoConfig: ZiniaoConfig = {
  clientPath: "",
  driverPath: "",
  socketPort: 1888,
  listenHost: "127.0.0.1",
  company: "",
  username: "",
  password: "",
  requestTimeoutMs: 120000
};

export function normalizeZiniaoConfig(input: Partial<ZiniaoConfig>, existing?: ZiniaoConfig): ZiniaoConfig {
  const socketPort = Number(input.socketPort ?? existing?.socketPort ?? defaultZiniaoConfig.socketPort);
  const requestTimeoutMs = Number(input.requestTimeoutMs ?? existing?.requestTimeoutMs ?? defaultZiniaoConfig.requestTimeoutMs);
  return {
    clientPath: stringOrExisting(input.clientPath, existing?.clientPath),
    driverPath: stringOrExisting(input.driverPath, existing?.driverPath),
    socketPort: Number.isFinite(socketPort) && socketPort > 0 ? Math.trunc(socketPort) : defaultZiniaoConfig.socketPort,
    listenHost: normalizeLoopbackHost(input.listenHost, existing?.listenHost),
    company: stringOrExisting(input.company, existing?.company),
    username: stringOrExisting(input.username, existing?.username),
    password: input.password && input.password.trim().length > 0 ? input.password.trim() : existing?.password || "",
    requestTimeoutMs: Number.isFinite(requestTimeoutMs) && requestTimeoutMs >= 5000
      ? Math.trunc(requestTimeoutMs)
      : defaultZiniaoConfig.requestTimeoutMs
  };
}

export function toPublicZiniaoConfig(config: ZiniaoConfig): PublicZiniaoConfig {
  return {
    clientPath: config.clientPath,
    driverPath: config.driverPath,
    socketPort: config.socketPort,
    listenHost: config.listenHost,
    company: config.company,
    username: config.username,
    requestTimeoutMs: config.requestTimeoutMs,
    passwordConfigured: config.password.length > 0,
    passwordMasked: maskSecret(config.password)
  };
}

export function isZiniaoConfigured(config: ZiniaoConfig) {
  return Boolean(config.clientPath && config.company && config.username && config.password && config.socketPort);
}

export function maskSecret(value: string) {
  if (!value) {
    return "";
  }
  if (value.length <= 4) {
    return `${value.slice(0, 1)}***`;
  }
  return `${value.slice(0, 2)}****${value.slice(-2)}`;
}

function stringOrExisting(value: unknown, existing = "") {
  return typeof value === "string" ? value.trim() : existing;
}

function normalizeLoopbackHost(value: unknown, existing = "") {
  const candidate = stringOrExisting(value, existing).toLowerCase();
  return ["127.0.0.1", "localhost", "::1"].includes(candidate)
    ? candidate
    : defaultZiniaoConfig.listenHost;
}
