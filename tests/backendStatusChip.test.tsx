/**
 * The backend line as a packaged build draws it.
 *
 * `import.meta.env.DEV` is what picks the shape, and a test run has no dev server,
 * so this renders exactly what `vite build` ships: the dot and the port, and
 * nothing a reader could press. That is the point of the test — the address, the
 * Swagger path and the click are a developer's tools, and a regression that put
 * them back on a reader's screen would be a door nobody asked for.
 *
 * The developer's shape is the same component with the flag on, so it is exercised
 * by running the app rather than here.
 */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BackendStatusChip } from "../src/components/BackendStatusBar";

describe("BackendStatusChip in a packaged build", () => {
  const html = renderToStaticMarkup(<BackendStatusChip />);

  test("is a status line rather than a control", () => {
    expect(html).not.toContain("<button");
    expect(html).toContain('role="status"');
    expect(html).toContain("backend-status is-static");
  });

  test("keeps the dot and the word, and nothing of the address", () => {
    expect(html).toContain("backend-status-dot");
    expect(html).toContain("Backend");
    expect(html).not.toContain("localhost");
    expect(html).not.toContain("127.0.0.1");
    expect(html).not.toContain("api-docs");
    expect(html).not.toContain("API docs");
  });
});
