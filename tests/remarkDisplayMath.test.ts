import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { remarkDisplayMath } from "../src/markdown/remarkDisplayMath";
import { renderNoteMarkdown } from "../src/notesHtml";

function renderViaReactMarkdown(markdown: string): string {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm, remarkMath, remarkDisplayMath],
        rehypePlugins: [rehypeKatex],
      },
      markdown,
    ),
  );
}

describe("remarkDisplayMath", () => {
  test("promotes single-line $$...$$ to display math (.katex-display)", () => {
    for (const md of [
      "$$\\int_a^b f(x)\\,dx$$",
      "$$ \\int_a^b f(x)\\,dx $$",
      "$$\\text{CSMS} \\xrightarrow{\\text{pending plz}} \\text{Charging Station}$$",
    ]) {
      const reactHtml = renderViaReactMarkdown(md);
      expect(reactHtml).toContain('class="katex-display"');
      expect(reactHtml).not.toMatch(/^<p>/);

      const exportHtml = renderNoteMarkdown(md);
      expect(exportHtml).toContain('class="katex-display"');
    }
  });

  test("keeps multi-line $$\\n...\\n$$ as display math", () => {
    const html = renderViaReactMarkdown("$$\n\\int_a^b f(x)\\,dx\n$$");
    expect(html).toContain('class="katex-display"');
  });

  test("leaves single-dollar $...$ as inline math", () => {
    const html = renderViaReactMarkdown("$\\int_a^b f(x)\\,dx$");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("katex-display");
    expect(html).toMatch(/^<p>/);
  });

  test("splits $$...$$ out of surrounding paragraph text without blank lines", () => {
    const html = renderViaReactMarkdown("Before\n$$E = mc^2$$\nAfter");
    expect(html).toContain("<p>Before</p>");
    expect(html).toContain('class="katex-display"');
    expect(html).toContain("<p>After</p>");
  });

  test("handles $$...$$ inside lists, blockquotes, and table cells", () => {
    expect(renderViaReactMarkdown("- $$E = mc^2$$")).toMatch(/<li>\s*<span class="katex-display">/);
    expect(renderViaReactMarkdown("> $$E = mc^2$$")).toMatch(
      /<blockquote>\s*<span class="katex-display">/,
    );
    expect(renderViaReactMarkdown("| Formula |\n| --- |\n| $$E = mc^2$$ |")).toMatch(
      /<td>\s*<span class="katex-display">/,
    );
  });

  test("does not touch $$ inside inline code or fenced code", () => {
    const html = renderViaReactMarkdown("`$$E = mc^2$$`");
    expect(html).not.toContain("katex");
    expect(html).toContain("<code>$$E = mc^2$$</code>");
  });
});
