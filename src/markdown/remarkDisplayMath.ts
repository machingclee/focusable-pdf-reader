/**
 * Treat single-line `$$ ... $$` as display math, matching multi-line `$$\n...\n$$`.
 *
 * `remark-math@6` (via `micromark-extension-math@3`) only parses `$$` as block
 * display math (`math`) when the opening `$$` is followed by a newline. Writing
 * `$$E = mc^2$$` or `$$ \int_a^b f(x)\,dx $$` on one line falls back to
 * `inlineMath`, which `rehype-katex` renders inline and left-aligned instead of
 * as a centred `.katex-display` block.
 *
 * This remark pass checks the original source span of each `inlineMath` node
 * and promotes double-dollar `$$...$$` spans to `math` display blocks, while
 * leaving single-dollar `$...$` spans inline.
 */

type PositionPoint = {
  line?: number;
  column?: number;
  offset?: number;
};

type Position = {
  start?: PositionPoint;
  end?: PositionPoint;
};

type MdastNode = {
  type: string;
  value?: string;
  meta?: string | null;
  children?: MdastNode[];
  position?: Position;
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    hChildren?: unknown[];
  };
};

type VFileLike = {
  value?: unknown;
  toString(): string;
};

function isDoubleDollarInlineMath(node: MdastNode, source: string): boolean {
  if (node.type !== "inlineMath") return false;
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (typeof start !== "number" || typeof end !== "number" || end - start < 4) return false;
  const raw = source.slice(start, end);
  return raw.startsWith("$$") && raw.endsWith("$$");
}

/** Build a block display-math node matching `mdast-util-math`'s HAST mapping. */
function toDisplayMathBlock(node: MdastNode): MdastNode {
  const value = node.value ?? "";
  return {
    type: "math",
    meta: null,
    value,
    position: node.position,
    data: {
      hName: "pre",
      hChildren: [
        {
          type: "element",
          tagName: "code",
          properties: { className: ["language-math", "math-display"] },
          children: [{ type: "text", value }],
        },
      ],
    },
  };
}

/** Trim boundary newlines/spaces left behind when a `$$...$$` line is split out of a paragraph. */
function trimParagraphSegment(nodes: MdastNode[]): MdastNode[] {
  const result = nodes.map((child) => (child.type === "text" ? { ...child } : child));

  while (result.length > 0) {
    const first = result[0];
    if (first.type === "break") {
      result.shift();
      continue;
    }
    if (first.type === "text") {
      const trimmed = (first.value ?? "").replace(/^[ \t]*\r?\n/, "");
      if (trimmed.length === 0 || /^[ \t\r\n]+$/.test(trimmed)) {
        result.shift();
        continue;
      }
      first.value = trimmed;
    }
    break;
  }

  while (result.length > 0) {
    const last = result[result.length - 1];
    if (last.type === "break") {
      result.pop();
      continue;
    }
    if (last.type === "text") {
      const trimmed = (last.value ?? "").replace(/\r?\n[ \t]*$/, "");
      if (trimmed.length === 0 || /^[ \t\r\n]+$/.test(trimmed)) {
        result.pop();
        continue;
      }
      last.value = trimmed;
    }
    break;
  }

  return result;
}

function splitParagraphWithDisplayMath(paragraph: MdastNode, source: string): MdastNode[] {
  const children = paragraph.children ?? [];
  const blocks: MdastNode[] = [];
  let buffer: MdastNode[] = [];

  const flush = () => {
    const trimmed = trimParagraphSegment(buffer);
    buffer = [];
    if (trimmed.length === 0) return;
    const firstPos = trimmed[0].position?.start;
    const lastPos = trimmed[trimmed.length - 1].position?.end;
    blocks.push({
      type: "paragraph",
      children: trimmed,
      position: firstPos && lastPos ? { start: firstPos, end: lastPos } : paragraph.position,
    });
  };

  for (const child of children) {
    if (isDoubleDollarInlineMath(child, source)) {
      flush();
      blocks.push(toDisplayMathBlock(child));
    } else {
      buffer.push(child);
    }
  }
  flush();

  return blocks;
}

function transformChildren(children: MdastNode[], source: string): MdastNode[] {
  const next: MdastNode[] = [];

  for (const child of children) {
    if (
      child.type === "paragraph" &&
      child.children?.some((grandchild) => isDoubleDollarInlineMath(grandchild, source))
    ) {
      next.push(...splitParagraphWithDisplayMath(child, source));
      continue;
    }

    if (isDoubleDollarInlineMath(child, source)) {
      // Inside a non-paragraph container (e.g. a table cell), promote to display
      // math in place so `rehype-katex` still emits a centred `.katex-display`.
      next.push({
        ...child,
        data: {
          ...child.data,
          hName: "code",
          hProperties: {
            ...(child.data?.hProperties ?? {}),
            className: ["language-math", "math-display"],
          },
          hChildren: [{ type: "text", value: child.value ?? "" }],
        },
      });
      continue;
    }

    if (child.children) {
      child.children = transformChildren(child.children, source);
    }
    next.push(child);
  }

  return next;
}

/**
 * Remark plugin: promote single-line `$$...$$` spans to centred display math.
 * Must run after `remark-math`.
 */
export function remarkDisplayMath() {
  return (tree: MdastNode, file: VFileLike) => {
    const source = typeof file.value === "string" ? file.value : String(file);
    if (!source.includes("$$") || !tree.children) return;
    tree.children = transformChildren(tree.children, source);
  };
}
