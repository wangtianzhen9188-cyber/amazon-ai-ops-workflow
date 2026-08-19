import http from "node:http";
import crypto from "node:crypto";

const HOST = process.env.CLAUDE_AIGCFOX_PROXY_HOST || "127.0.0.1";
const PORT = Number(process.env.CLAUDE_AIGCFOX_PROXY_PORT || "48217");
const UPSTREAM_BASE_URL = (process.env.AIGCFOX_BASE_URL || "https://api.aigcfox.net/v1").replace(/\/+$/, "");
const UPSTREAM_MODEL = process.env.AIGCFOX_MODEL || "gpt-5.5";
const CLAUDE_MODEL = process.env.CLAUDE_PROXY_MODEL || "claude-sonnet-4-5";
const API_KEY = process.env.AIGCFOX_API_KEY;

if (!API_KEY) {
  console.error("AIGCFOX_API_KEY is required.");
  process.exit(1);
}

function jsonResponse(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function normalizeContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (!part || typeof part !== "object") return "";
      if (part.type === "text") return part.text || "";
      if (part.type === "tool_result") {
        return typeof part.content === "string" ? part.content : normalizeContent(part.content);
      }
      if (part.type === "image") return "[image omitted]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function normalizeSystem(system) {
  if (!system) return "";
  if (typeof system === "string") return system;
  return normalizeContent(system);
}

function toOpenAiMessages(body) {
  const messages = [];
  const system = normalizeSystem(body.system);
  if (system) messages.push({ role: "system", content: system });

  for (const message of body.messages || []) {
    const role = message.role === "assistant" ? "assistant" : "user";
    const content = normalizeContent(message.content);
    messages.push({ role, content });
  }

  if (messages.length === 0) messages.push({ role: "user", content: "" });
  return messages;
}

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(String(text).length / 4));
}

function anthropicError(status, message, type = "api_error") {
  return {
    type: "error",
    error: {
      type,
      message,
    },
  };
}

async function callOpenAi(body) {
  const payload = {
    model: UPSTREAM_MODEL,
    messages: toOpenAiMessages(body),
    max_tokens: body.max_tokens || 1024,
    stream: false,
  };

  if (typeof body.temperature === "number") payload.temperature = body.temperature;
  if (typeof body.top_p === "number") payload.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length > 0) {
    payload.stop = body.stop_sequences;
  }

  const response = await fetch(`${UPSTREAM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const responseText = await response.text();
  let data;
  try {
    data = responseText ? JSON.parse(responseText) : {};
  } catch {
    data = { raw: responseText };
  }

  if (!response.ok) {
    const message = data?.error?.message || responseText || `Upstream returned HTTP ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.upstream = data;
    throw error;
  }

  return {
    text: data?.choices?.[0]?.message?.content || "",
    usage: data?.usage || {},
    upstreamModel: data?.model,
  };
}

function toAnthropicMessage(body, upstream) {
  const outputText = upstream.text || "";
  const inputText = JSON.stringify(body.messages || []);

  return {
    id: `msg_${crypto.randomBytes(12).toString("hex")}`,
    type: "message",
    role: "assistant",
    model: body.model || CLAUDE_MODEL,
    content: [{ type: "text", text: outputText }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: upstream.usage.prompt_tokens || estimateTokens(inputText),
      output_tokens: upstream.usage.completion_tokens || estimateTokens(outputText),
    },
  };
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function handleMessages(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req) || "{}");
  } catch {
    jsonResponse(res, 400, anthropicError(400, "Invalid JSON request body.", "invalid_request_error"));
    return;
  }

  try {
    const upstream = await callOpenAi(body);
    const message = toAnthropicMessage(body, upstream);

    if (body.stream === true) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      writeSse(res, "message_start", {
        type: "message_start",
        message: { ...message, content: [], stop_reason: null, usage: { input_tokens: message.usage.input_tokens, output_tokens: 0 } },
      });
      writeSse(res, "content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      if (message.content[0].text) {
        writeSse(res, "content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: message.content[0].text },
        });
      }
      writeSse(res, "content_block_stop", { type: "content_block_stop", index: 0 });
      writeSse(res, "message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: message.usage.output_tokens },
      });
      writeSse(res, "message_stop", { type: "message_stop" });
      res.end();
      return;
    }

    jsonResponse(res, 200, message);
  } catch (error) {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;
    jsonResponse(res, status, anthropicError(status, error.message || "Upstream request failed."));
  }
}

function handleModels(res) {
  jsonResponse(res, 200, {
    object: "list",
    data: [
      {
        id: CLAUDE_MODEL,
        object: "model",
        type: "model",
        display_name: `Claude Sonnet via ${UPSTREAM_MODEL}`,
        created: 1735689600,
        owned_by: "anthropic",
        anthropic_family_tier: "sonnet",
        is_family_default: true,
      },
    ],
  });
}

function handleCountTokens(req, res) {
  readBody(req)
    .then((text) => {
      jsonResponse(res, 200, { input_tokens: estimateTokens(text) });
    })
    .catch(() => {
      jsonResponse(res, 400, anthropicError(400, "Invalid token count request.", "invalid_request_error"));
    });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    jsonResponse(res, 200, { ok: true, upstream: UPSTREAM_BASE_URL, upstreamModel: UPSTREAM_MODEL, claudeModel: CLAUDE_MODEL });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === `/v1/models/${CLAUDE_MODEL}`)) {
    handleModels(res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/messages") {
    handleMessages(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/messages/count_tokens") {
    handleCountTokens(req, res);
    return;
  }

  jsonResponse(res, 404, anthropicError(404, `No route for ${req.method} ${url.pathname}`, "not_found_error"));
});

server.listen(PORT, HOST, () => {
  console.log(`Claude AIGC Fox proxy listening on http://${HOST}:${PORT}`);
  console.log(`Upstream: ${UPSTREAM_BASE_URL}/chat/completions (${UPSTREAM_MODEL})`);
});

