import { LogController } from "fastify";

function isProbe(request) {
  return request.routeOptions?.url === "/ready" || request.routeOptions?.url === "/health";
}

// Wait for a probe's outcome. Keep failures visible without logging each poll.
export class ApiLogController extends LogController {
  incomingRequest(request, reply) {
    if (!isProbe(request)) super.incomingRequest(request, reply);
  }

  requestCompleted(error, request, reply) {
    if (!isProbe(request) || error) return super.requestCompleted(error, request, reply);
    if (reply.statusCode >= 400) {
      request.log.warn({
        event: "probe-failed", route: request.routeOptions.url, statusCode: reply.statusCode
      }, "Health check failed");
    }
  }
}

// One monotonic clock per upload. Keep only durations and counts in the log.
// Failed requests report just the phases that finished.
export class UploadProfile {
  #last = performance.now();
  values = {};

  mark(phase) {
    const now = performance.now();
    this.values[phase] = Math.round((now - this.#last) * 1000) / 1000;
    this.#last = now;
  }
}

export const uploadHooks = {
  async preParsing(request, _reply, stream) {
    request.upload = new UploadProfile();
    return stream;
  },
  async preValidation(request) {
    request.upload.mark("receiveAndParseMs");
  },
  async preSerialization(request, reply, payload) {
    if (reply.statusCode === 200) request.upload.mark("handlerFinishMs");
    return payload;
  },
  async onSend(request, reply, payload) {
    if (reply.statusCode === 200) request.upload.mark("responseEncodeMs");
    return payload;
  }
};

function byteCount(header) {
  return header == null ? null : Number(header);
}

export function requestMetrics(request, reply) {
  return {
    route: request.routeOptions.url || "unmatched",
    method: request.method,
    statusCode: reply.statusCode,
    elapsedMs: Math.round(reply.elapsedTime * 1000) / 1000,
    // A chunked body has no declared length. Never re-encode it just to measure it.
    requestBytes: byteCount(request.headers["content-length"]),
    responseBytes: byteCount(reply.getHeader("content-length")),
    upload: request.upload?.values
  };
}
