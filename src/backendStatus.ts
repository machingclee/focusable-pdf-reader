/**
 * Helpers for the bottom-right backend pill.
 *
 * The backend documents itself from the Zod schemas (`backend/src/schemas.ts`):
 * Swagger UI at `/api-docs`, the OpenAPI document at `/api-docs.json`. See the
 * "Swagger" section of `backend/README.md`.
 *
 * Kept free of React and of `import.meta.env` so it can be unit tested.
 */

/** Swagger UI path, registered by `setupSwagger` in `backend/src/app.ts`. */
export const API_DOCS_PATH = "/api-docs";

/** The interactive docs for a backend base URL, e.g. `http://127.0.0.1:4317/api-docs`. */
export function apiDocsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${API_DOCS_PATH}`;
}

/**
 * Short form of the address for the status line: `http://127.0.0.1:4317`
 * becomes `localhost:4317`, because that is what people type in a browser bar.
 * Any other host is shown as-is, with its port when it has one. A path the
 * backend is mounted under is kept — `localhost:21930/api` is where it answers,
 * not just where it lives — but the empty root path adds nothing, so it goes.
 */
export function backendAddressLabel(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return baseUrl;
  }
  const { hostname } = url;
  const host = hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]" ? "localhost" : hostname;
  const authority = url.port ? `${host}:${url.port}` : host;
  return `${authority}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * The port a packaged build's status line names, and nothing else: `55414`.
 *
 * A finished app is read by someone opening a PDF, not by someone looking for a
 * Swagger UI, so the line shrinks to the one fact that is still theirs — which of
 * the machine's ports is this app's backend on, the thing a bug report quotes. The
 * host would add nothing there: there is one backend and it is on this machine.
 *
 * Null when the URL names no port, which is what a status line writes as no port
 * at all rather than a made-up 80.
 */
export function backendPortLabel(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  return url.port.length > 0 ? url.port : null;
}
