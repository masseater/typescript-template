import { run } from "@r_masseater/masseater-utils/workers-tracing/effect";
import {
  requestSpan,
  serverFnSpan,
} from "@r_masseater/masseater-utils/workers-tracing/tanstack-start";
import { createMiddleware, createStart } from "@tanstack/react-start";
import { Effect, Option, Record as Rec } from "effect";
import { Base64 } from "effect/encoding";
import { SECURITY_HEADERS } from "security-headers";

import { withWebAnalytics } from "#/app/server/web-analytics.server";
import { DOCUMENT_CACHE_CONTROL, SEARCH_INDEX_ORIGIN, noncePolicy } from "#/shared/config";

const NONCE_BYTES = 16;

const responseHeaders = createMiddleware().server(({ next }) =>
  run(
    Effect.gen(function* secure() {
      const nonce = Base64.encode(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)));
      const result = yield* Effect.promise(() => Promise.resolve(next({ context: { nonce } })));
      const secured = new Response(withWebAnalytics(result.response).body, result.response);
      for (const [name, value] of Rec.toEntries(SECURITY_HEADERS)) {
        secured.headers.set(name, value);
      }
      secured.headers.set("Content-Security-Policy", noncePolicy(nonce));
      secured.headers.set("Cache-Control", DOCUMENT_CACHE_CONTROL);
      if (Option.isNone(SEARCH_INDEX_ORIGIN)) {
        secured.headers.set("X-Robots-Tag", "noindex");
      }
      return { ...result, response: secured };
    }),
  ),
);

export const startInstance = createStart(() => ({
  requestMiddleware: [requestSpan, responseHeaders],
  functionMiddleware: [serverFnSpan],
}));
