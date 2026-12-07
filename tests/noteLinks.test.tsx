/**
 * External links in rendered markdown notes.
 *
 * Notes render in several places — cards in the notes column and library,
 * nested note references, annotation references, page annotations, and the note
 * dialog's preview. Every one of them must intercept external links and hand
 * them to the OS default browser instead of navigating the Tauri webview.
 */
import type { MouseEvent as ReactMouseEvent, ReactElement } from "react";
import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { isExternalHref, openExternalLink } from "../src/markdown/links";
import { NoteLink } from "../src/markdown/NoteLink";

/**
 * `NoteReference` pulls `StripThumbnail` → `pdf.ts` (Vite `?url` worker), which
 * bun's test runner cannot resolve. Nothing here renders a PDF.
 */
mock.module("../src/pdf", () => ({
  openPdfDocument: () => {
    throw new Error("this test never opens a document");
  },
}));

const { noteRefComponents } = await import("../src/components/NoteReference");
const { default: MarkdownNote } = await import("../src/components/MarkdownNote");

function fakeMouseEvent(button = 0) {
  let defaultPrevented = false;
  let propagationStopped = false;
  const event = {
    button,
    preventDefault: () => {
      defaultPrevented = true;
    },
    stopPropagation: () => {
      propagationStopped = true;
    },
  } as unknown as ReactMouseEvent<HTMLAnchorElement>;
  return {
    event,
    defaultPrevented: () => defaultPrevented,
    propagationStopped: () => propagationStopped,
  };
}

describe("isExternalHref", () => {
  test("treats external URLs and non-hash paths as external so the webview never navigates", () => {
    expect(isExternalHref("https://example.com/docs")).toBe(true);
    expect(isExternalHref("http://example.com")).toBe(true);
    expect(isExternalHref("mailto:reader@example.com")).toBe(true);
    expect(isExternalHref("file:///tmp/paper.pdf")).toBe(true);
    expect(isExternalHref("/relative/path")).toBe(true);
  });

  test("leaves in-document anchors and empty hrefs alone", () => {
    expect(isExternalHref("#section-1")).toBe(false);
    expect(isExternalHref("  #section-1  ")).toBe(false);
    expect(isExternalHref("")).toBe(false);
    expect(isExternalHref("   ")).toBe(false);
    expect(isExternalHref(null)).toBe(false);
    expect(isExternalHref(undefined)).toBe(false);
  });
});

describe("openExternalLink", () => {
  test("refuses relative links instead of resolving them against the app origin", async () => {
    await expect(openExternalLink("/relative")).rejects.toThrow("Not an absolute link");
  });

  test("falls back to window.open when running in a plain browser outside Tauri", async () => {
    const opened: Array<[string, string, string]> = [];
    const previousWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        open: (url: string, target: string, features: string) => {
          opened.push([url, target, features]);
        },
      },
    });
    try {
      await openExternalLink("  https://example.com/paper  ");
      expect(opened).toEqual([["https://example.com/paper", "_blank", "noopener,noreferrer"]]);
      await expect(openExternalLink("javascript:alert(1)")).rejects.toThrow(
        "Unsupported link outside Tauri",
      );
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previousWindow,
      });
    }
  });
});

describe("NoteLink", () => {
  test("intercepts clicks on external links and opens them externally", () => {
    const opened: string[] = [];
    const element = NoteLink({
      href: "https://example.com/article",
      children: "Read article",
      node: { type: "element" },
      onOpenExternal: (href) => {
        opened.push(href);
      },
    }) as ReactElement<{
      href?: string;
      node?: unknown;
      onClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
      onAuxClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
      onDoubleClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
    }>;

    expect(element.props.href).toBe("https://example.com/article");
    expect("node" in element.props).toBe(false);

    const click = fakeMouseEvent(0);
    element.props.onClick?.(click.event);
    expect(click.defaultPrevented()).toBe(true);
    expect(click.propagationStopped()).toBe(true);
    expect(opened).toEqual(["https://example.com/article"]);

    const middle = fakeMouseEvent(1);
    element.props.onAuxClick?.(middle.event);
    expect(middle.defaultPrevented()).toBe(true);
    expect(middle.propagationStopped()).toBe(true);
    expect(opened).toEqual(["https://example.com/article", "https://example.com/article"]);

    const right = fakeMouseEvent(2);
    element.props.onAuxClick?.(right.event);
    expect(right.defaultPrevented()).toBe(false);
    expect(opened).toHaveLength(2);

    const dbl = fakeMouseEvent(0);
    element.props.onDoubleClick?.(dbl.event);
    expect(dbl.propagationStopped()).toBe(true);
  });

  test("does not intercept in-document hash links", () => {
    const opened: string[] = [];
    const element = NoteLink({
      href: "#overview",
      children: "Overview",
      onOpenExternal: (href) => {
        opened.push(href);
      },
    }) as ReactElement<{
      onClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
      onDoubleClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
    }>;

    const click = fakeMouseEvent(0);
    element.props.onClick?.(click.event);
    expect(click.defaultPrevented()).toBe(false);
    expect(click.propagationStopped()).toBe(false);
    expect(opened).toEqual([]);

    const dbl = fakeMouseEvent(0);
    element.props.onDoubleClick?.(dbl.event);
    expect(dbl.propagationStopped()).toBe(false);
  });
});

describe("note markdown renderers", () => {
  test("noteRefComponents wires NoteLink as the anchor renderer", () => {
    expect(noteRefComponents.a).toBe(NoteLink);
  });

  test("MarkdownNote renders parsed markdown links as clean anchors", () => {
    const html = renderToStaticMarkup(
      <MarkdownNote markdown="See [Example](https://example.com/path) for details." />,
    );
    expect(html).toContain('<a href="https://example.com/path">Example</a>');
    expect(html).not.toContain("node=");
  });
});
