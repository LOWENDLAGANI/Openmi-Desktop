export * as WebSearchOpenmi from "./openmi.js"

import { Effect } from "effect"
import { OpenmiCloud } from "@opencode/util/openmi-cloud"
import { WebSearchProvider } from "./provider.js"

/**
 * Web search backed by Openmi Cloud's authenticated `/functions/v1/search` proxy.
 *
 * The provider is always listed and becomes the default; using it requires `openmi login`.
 */
export const Plugin = WebSearchProvider.definePlugin({
  id: "openmi",
  name: "Openmi",
  env: "OPENMI_API_KEY",
  execute: (input) =>
    Effect.tryPromise({
      try: () => OpenmiCloud.searchWeb({ query: input.query }),
      catch: (cause) => cause,
    }).pipe(
      Effect.map((results) =>
        results.map((result) => {
          const published = result.published ? Date.parse(result.published) : Number.NaN
          return {
            url: result.url,
            title: result.title,
            ...(result.snippet ? { content: result.snippet } : {}),
            time: Number.isFinite(published) ? { published } : {},
          }
        }),
      ),
    ),
})
