/**
 * A link in a rendered note — on a card, inside a nested note or annotation
 * reference, on a page annotation, or in the note dialog's preview.
 *
 * The webview must never navigate away on an external link, because every open
 * PDF, strip and panel lives in memory. External links are handed to the OS so
 * they open in the default browser instead; in-document `#...` anchors are left
 * to the preview.
 */
import type { AnchorHTMLAttributes, MouseEvent as ReactMouseEvent } from "react";
import { isExternalHref, openExternalLink } from "./links";

export type NoteLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  /** `react-markdown` passes the parsed hast node; strip it before rendering `<a>`. */
  node?: unknown;
  /** Override for tests; defaults to `openExternalLink`. */
  onOpenExternal?: (href: string) => Promise<void> | void;
};

export function NoteLink({
  href,
  children,
  node,
  onClick,
  onAuxClick,
  onDoubleClick,
  onOpenExternal = openExternalLink,
  ...rest
}: NoteLinkProps) {
  void node;
  const external = isExternalHref(href);

  const openExternal = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    void Promise.resolve(onOpenExternal(href as string)).catch(console.error);
  };

  return (
    <a
      {...rest}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (!external) return;
        openExternal(event);
      }}
      onAuxClick={(event) => {
        onAuxClick?.(event);
        // Middle-click on an anchor would otherwise ask the webview to open it.
        if (!external || event.button !== 1) return;
        openExternal(event);
      }}
      onDoubleClick={(event) => {
        onDoubleClick?.(event);
        // A press on a link is not a press on the enclosing note card (whose
        // double-click opens the inline editor).
        if (external) event.stopPropagation();
      }}
    >
      {children}
    </a>
  );
}
