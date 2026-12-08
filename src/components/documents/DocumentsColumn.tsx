/**
 * The documents column: every PDF the backend knows, in folders, with its tags.
 *
 * This is the Library's left pane, and the column the PDF view puts where the
 * pages rail stands. Both hosts get the same rows — filter, rename, file, tag,
 * open — because a second copy would drift. The list of notes is not part of it:
 * the Library passes `notes` and lays that list beside the column, and the PDF
 * view does not, so the column there is only the library.
 *
 * The column owns the list, the selection and the layers that follow the pointer.
 * What "open this document" means is the host's, so that arrives as a callback.
 * How wide the column is, and the seam that sets it, are the host's too: the
 * Library remembers a split against its notes, and the PDF view remembers a
 * width against the page.
 *
 * "Add a PDF from disk" is the one thing the column does not ask a host about: it
 * is the same viewer command wherever the column is drawn (the filesystem picker,
 * which imports through the library), so the button calls it directly.
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { FilePlus, FolderPlus, Tag as TagIcon, X } from "lucide-react";
import { apiErrorMessage } from "../../store/api/baseApi";
import { pdfTagApi } from "../../store/api/pdfTagApi";
import { documentIdForRenameShortcut } from "../../documentRenameShortcut";
import { filterDocumentsByTag, pruneMissingTag } from "../../documentTagFilter";
import { copiedDocumentTags, copyDocumentTags } from "../../documentTagClipboard";
import { pdfDocumentApi } from "../../store/api/pdfDocumentApi";
import { pdfDocumentFolderApi } from "../../store/api/pdfDocumentFolderApi";
import { formatSavedAt } from "../../notesText";
import { forgetNotesListPlace } from "../../notesListPlace";
import type { PdfDocumentListItem } from "../../types/dto";
import { DocumentFolderBoard } from "../DocumentFolderBoard";
import { DocumentContextMenu } from "../DocumentContextMenu";
import { DocumentTagsPopover } from "../DocumentTagsPopover";
import { TagFilterInput } from "../TagFilterInput";
import { TagManagerPopover } from "../TagManagerPopover";
import { DocumentPagePreview } from "../DocumentPagePreview";
import { DocumentThumbnail } from "../DocumentThumbnail";
import { useViewerCommands } from "../app/viewerCommands";

/** How long the pointer must rest on a thumbnail before its preview appears.
 *
 * Short, because the preview is entered from that same sheet: a second read as a
 * wait for something that had not happened yet. Three hundred milliseconds is
 * still long enough that a pointer travelling across the rail does not open a box
 * on every row it passes.
 */
const PAGE_PREVIEW_DELAY_MS = 300;
/** Space between the thumbnail's right edge and the preview, so the two do not touch. */
const PAGE_PREVIEW_GAP_PX = 8;
/**
 * How long the preview waits to be entered after the pointer leaves its thumbnail.
 *
 * The box opens just clear of the pointer, so moving onto it means leaving the
 * icon first. This is the time that walk is given; without it the preview would
 * close before it could be reached, and it could never be turned.
 */
const PAGE_PREVIEW_HIDE_DELAY_MS = 260;
/**
 * How long after a shown panel is raised the reader's folds are drawn again.
 *
 * The overlay's own slide is 100ms (`.pdf-documents-pane`), so the rows arrive just
 * as the box has finished travelling rather than during it. Only a host that passes
 * `foldsRevealSignal` uses this.
 */
const FOLDS_REVEAL_MS = 100;
/** The folds drawn while the panel is arriving: none of them. */
const NO_FOLDS: ReadonlySet<number | "ungrouped"> = new Set();

export type DocumentsColumnProps = {
  /**
   * On screen, or kept mounted behind whatever replaced it.
   *
   * Hidden, the layers that follow the pointer would stand over the page —
   * they are portalled to the window's body, out of reach of a `display: none` —
   * and its keys would be taken from the viewer. The selection, the folded
   * folders and the filter stay either way.
   */
  visible: boolean;
  /** Make this document the PDF on screen. */
  onOpenDocument: (document: PdfDocumentListItem) => void;
  /**
   * Single-click selection of a document row in the column.
   *
   * Used by the Library view so selecting a PDF also opens/focuses its Library tab.
   */
  onSelectDocument?: (document: PdfDocumentListItem) => void;
  /**
   * Controlled selected document id when the host owns selection (e.g. Library tabs).
   * When omitted (`undefined`), the column manages selection locally.
   */
  selectedDocumentId?: number | null;
  /**
   * Open this document in a viewer window of its own, beside this one.
   *
   * Left out where there is no second window to open (the plain web build), so
   * the menu item can say why instead of doing nothing.
   */
  onOpenDocumentInNewWindow?: (document: PdfDocumentListItem) => void;
  /**
   * Show this document in the Library tab, with its strips beside it.
   *
   * Passed by the PDF view's documents overlay; omitted on the Library tab
   * itself, where the reader is already there.
   */
  onOpenDocumentInLibrary?: (document: PdfDocumentListItem) => void;
  /**
   * A document the host asked to select and bring into view (for example after
   * choosing "Open PDF in library" from the PDF view's documents overlay).
   * Cleared via `onRevealDocumentHandled` once applied.
   */
  revealDocumentId?: number | null;
  onRevealDocumentHandled?: () => void;
  /** The row is gone. The viewer resolves its path and closes the PDF when the file is gone. */
  onDocumentDeleted?: (document: PdfDocumentListItem) => void;
  /** Page-level status line, for backend errors and confirmations. */
  onStatus?: (message: string) => void;
  /**
   * The column's width, in px.
   *
   * Omitted when the host sizes the column itself — the PDF view sets the width
   * on the frame around it. The Library passes the split it remembers.
   */
  width?: number;
  /** The seam on the column's right edge. Omitted when the host draws its own. */
  onResizeStart?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  /**
   * Select the PDF already on screen whenever that document changes.
   *
   * The PDF view passes the open document so its row is the one marked. The
   * Library leaves it unset and lets a click, or the first row, decide.
   */
  preferredDocumentId?: number | null;
  /**
   * With nothing chosen yet, mark the first document.
   *
   * The Library does, so the notes beside the column are never an empty pane
   * on a library that has rows. The PDF view does not: a click is what marks a
   * row there, and the open document arrives through `preferredDocumentId`.
   */
  selectFirst?: boolean;
  /**
   * The notes of the selected document, laid beside this column.
   *
   * Only the Library passes it. The element it returns is the column's
   * sibling, so the two panes split the tab. The PDF view leaves it out, and
   * the column is the whole panel.
   */
  notes?: (document: PdfDocumentListItem | null) => ReactNode;
  /**
   * A press on the page asks for the panel to be put away.
   *
   * Only a host that draws the column as an overlay passes this: the PDF view's
   * panel is a drawer over the document, so once the reader is working on the paper
   * they are done with the library (see `PdfDocumentsPanel`). The Library leaves it
   * out — there is nothing to dismiss there.
   */
  onDismiss?: () => void;
  /**
   * The host's "the panel is up" flag, for a panel that slides in.
   *
   * The PDF view's overlay passes its own shown flag. Which folders the reader
   * opened is theirs and is never forgotten — but a panel that is arriving shows
   * them shut, and puts them back `FOLDS_REVEAL_MS` later, once the slide is over:
   * a library's rows (and their page thumbnails) mounting into a box that is still
   * travelling is what made raising it hitch.
   *
   * The Library passes nothing: its folders are always drawn as the reader left
   * them, because nothing on that tab arrives with an animation.
   */
  foldsRevealSignal?: boolean;
};

export const DocumentsColumn = forwardRef<HTMLElement, DocumentsColumnProps>(function DocumentsColumn({
  visible,
  onOpenDocument,
  onSelectDocument,
  selectedDocumentId,
  onOpenDocumentInNewWindow,
  onOpenDocumentInLibrary,
  revealDocumentId = null,
  onRevealDocumentHandled,
  onDocumentDeleted,
  onStatus,
  width,
  onResizeStart,
  preferredDocumentId = null,
  selectFirst = false,
  notes,
  onDismiss,
  foldsRevealSignal,
}, ref) {
  const { openPicker } = useViewerCommands();
  const { data: allDocuments = [], isLoading, isError, error } = pdfDocumentApi.endpoints.listDocuments.useQuery();
  const { data: documentFolders = [], isLoading: foldersLoading } =
    pdfDocumentFolderApi.endpoints.listPdfDocumentFolders.useQuery();
  const [reorderDocuments] = pdfDocumentApi.endpoints.reorderDocuments.useMutation();
  const [renameDocument] = pdfDocumentApi.endpoints.renameDocument.useMutation();
  const [deleteDocument] = pdfDocumentApi.endpoints.deleteDocument.useMutation();
  const [copyPdfTags] = pdfDocumentApi.endpoints.copyPdfTags.useMutation();
  const [createFolder] = pdfDocumentFolderApi.endpoints.createPdfDocumentFolder.useMutation();
  const [renameFolder] = pdfDocumentFolderApi.endpoints.renamePdfDocumentFolder.useMutation();
  const [deleteFolder] = pdfDocumentFolderApi.endpoints.deletePdfDocumentFolder.useMutation();
  const [reorderFolders] = pdfDocumentFolderApi.endpoints.reorderPdfDocumentFolders.useMutation();
  const [assignDocuments] = pdfDocumentFolderApi.endpoints.assignPdfDocumentsToFolder.useMutation();
  const [removeDocuments] = pdfDocumentFolderApi.endpoints.removePdfDocumentsFromFolder.useMutation();
  const [reorderMembers] = pdfDocumentFolderApi.endpoints.reorderPdfDocumentFolderMembers.useMutation();
  const [selectedId, setSelectedId] = useState<number | null>(() => revealDocumentId ?? null);
  /** The row a reveal request asked to scroll into view once its folder is open. */
  const [pendingScrollId, setPendingScrollId] = useState<number | null>(null);
  /** The row whose menu is open, and where the pointer was. */
  const [menu, setMenu] = useState<{ document: PdfDocumentListItem; x: number; y: number } | null>(null);
  /** The row whose name has been replaced by the rename field. */
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  /** The tag manager is anchored to its header button; null when closed. */
  const [tagManagerAnchor, setTagManagerAnchor] = useState<HTMLElement | null>(null);
  /** The tag the rail is narrowed by; null means no filter. */
  const [filterTagId, setFilterTagId] = useState<number | null>(null);
  /** Groups the reader has opened. Empty means every folder, and Ungrouped, starts closed. */
  const [openFolders, setOpenFolders] = useState<Set<number | "ungrouped">>(new Set());
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolderId, setRenamingFolderId] = useState<number | null>(null);
  /** The row whose tag assignment is open, and where the menu was. */
  const [assignment, setAssignment] = useState<{
    document: PdfDocumentListItem;
    x: number;
    y: number;
  } | null>(null);
  const tagManagerButtonRef = useRef<HTMLButtonElement>(null);
  /**
   * The pages floating beside the pointer that asked for them.
   *
   * Whether it stays open is decided by *where the pointer is*, not by the
   * enter/leave pairs the DOM reports. WebKit fires a leave with no related target
   * when the content under a still pointer is replaced — a page painted into the
   * canvas, say — and a preview that closed on its own paint would make its page
   * buttons useless: every press would be the last thing it ever did.
   */
  const [pagePreview, setPagePreview] = useState<{ path: string; x: number; y: number } | null>(null);
  const pagePreviewTimer = useRef<number | undefined>(undefined);
  const pagePreviewHideTimer = useRef<number | undefined>(undefined);
  /** The row's own first-page preview: the sheet the box is opened from. */
  const pagePreviewIcon = useRef<HTMLElement | null>(null);
  /** The last place the pointer was seen, in viewport pixels. */
  const pagePreviewPointer = useRef({ x: 0, y: 0 });
  const pagePreviewOpen = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** The box the rows scroll in — the place the reader left, kept across a raising. */
  const docScrollRef = useRef<HTMLDivElement | null>(null);
  /**
   * Where that box was last scrolled to.
   *
   * The column draws its rows shut while the panel is away (see `foldsRevealed`),
   * and a scroll container that loses its content loses its offset with it — so the
   * place is read off the box before it goes and written back when it returns.
   */
  const listScrollTop = useRef(0);
  const setSection = useCallback((node: HTMLElement | null) => {
    sectionRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);
  /**
   * The documents column took the last pointer press.
   *
   * A click on a folder heading or the column's empty space leaves focus on the
   * page, not on a row, and F2 or Enter should still rename the highlighted
   * document. A press in the notes beside it clears the flag, so Enter there
   * stays a note.
   */
  const documentsColumnActive = useRef(false);

  // Every opened PDF. A document with no strips still belongs in this list;
  // the right pane says that it has none.
  const documents = allDocuments;

  // The catalogue is needed for the field's matches and the chip's label; the
  // rows themselves carry ids only.
  const { data: allTags = [] } = pdfTagApi.endpoints.listPdfTags.useQuery();
  const filtering = filterTagId !== null;
  const visibleDocuments = useMemo(
    () => filterDocumentsByTag(documents, filterTagId),
    [documents, filterTagId],
  );

  // A tag deleted in the manager (or another window) must leave the filter, or
  // the rail would show nothing and look broken.
  useEffect(() => {
    setFilterTagId((id) => pruneMissingTag(id, allTags));
  }, [allTags]);

  // The row a click marked, or — on an uncontrolled Library — the first, so the
  // notes beside the column are never an empty pane while the library has rows.
  // When `selectedDocumentId` is provided (Library tabs), the host owns selection.
  const effectiveSelectedId = selectedDocumentId !== undefined ? selectedDocumentId : selectedId;
  const selectedDocument =
    documents.find((document) => document.id === effectiveSelectedId) ??
    (selectedDocumentId === undefined && selectFirst ? documents[0] : undefined) ??
    null;

  // The PDF on screen is the row to mark, and a different PDF is a different row.
  // A click in between is left alone: this only moves when the open document does.
  useEffect(() => {
    if (preferredDocumentId == null) return;
    setSelectedId(preferredDocumentId);
  }, [preferredDocumentId]);

  // A reveal request (such as "Open PDF in library" from the PDF view's overlay)
  // selects the document, clears the tag filter only when it hides that row, opens
  // a folder holding it, and queues a scroll so the row is on screen.
  useEffect(() => {
    if (!visible || revealDocumentId == null) return;
    if (isLoading || foldersLoading) return;
    const document = documents.find((candidate) => candidate.id === revealDocumentId);
    if (!document) {
      onRevealDocumentHandled?.();
      return;
    }
    setSelectedId(document.id);
    setFilterTagId((current) =>
      current === null || document.tags.some((tag) => tag.id === current) ? current : null,
    );
    setOpenFolders((current) => {
      const folders = documentFolders.filter((entry) => entry.pdf_document_ids.includes(document.id));
      if (folders.length === 0) {
        if (current.has("ungrouped")) return current;
        const next = new Set(current);
        next.add("ungrouped");
        return next;
      }
      if (folders.some((folder) => current.has(folder.id))) return current;
      const next = new Set(current);
      next.add(folders[0].id);
      return next;
    });
    setPendingScrollId(document.id);
    onRevealDocumentHandled?.();
  }, [
    visible,
    revealDocumentId,
    isLoading,
    foldersLoading,
    documents,
    documentFolders,
    onRevealDocumentHandled,
  ]);

  // Scroll the revealed row into view once its folder has opened and the list has
  // laid out, before the browser paints.
  useLayoutEffect(() => {
    if (!visible || pendingScrollId == null) return;
    const scroller = docScrollRef.current;
    if (!scroller) return;
    const row = scroller.querySelector<HTMLElement>(`[data-document-id="${pendingScrollId}"]`);
    if (row) {
      row.scrollIntoView?.({ block: "nearest" });
      listScrollTop.current = scroller.scrollTop;
    }
    setPendingScrollId(null);
  }, [visible, pendingScrollId, openFolders, filterTagId]);

  const errorMessage = isError ? (apiErrorMessage(error) ?? "Could not load documents.") : null;
  // The chip that names the filter. A tag that is gone has no chip and, as the
  // effect above says, no filter either.
  const filterTag = filterTagId === null ? null : (allTags.find((tag) => tag.id === filterTagId) ?? null);

  const documentsById = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents],
  );
  const filedIds = useMemo(() => {
    const ids = new Set<number>();
    for (const folder of documentFolders) {
      for (const id of folder.pdf_document_ids) ids.add(id);
    }
    return ids;
  }, [documentFolders]);
  const folderSections = useMemo(
    () => documentFolders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      documents: folder.pdf_document_ids.flatMap((id) => {
        const document = documentsById.get(id);
        if (!document) return [];
        return filterDocumentsByTag([document], filterTagId);
      }),
    })),
    [documentFolders, documentsById, filterTagId],
  );
  const ungroupedDocuments = useMemo(
    () => filterDocumentsByTag(
      documents.filter((document) => !filedIds.has(document.id)),
      filterTagId,
    ),
    [documents, filedIds, filterTagId],
  );

  const reorder = useCallback(
    async (documentIds: number[]) => {
      try {
        await reorderDocuments({ document_ids: documentIds }).unwrap();
      } catch (cause) {
        onStatus?.(apiErrorMessage(cause) ?? "Could not reorder documents.");
      }
    },
    [onStatus, reorderDocuments],
  );

  const rename = useCallback(
    async (id: number, name: string) => {
      setSavingId(id);
      try {
        await renameDocument({ id, name }).unwrap();
        setRenamingId(null);
      } catch (cause) {
        onStatus?.(apiErrorMessage(cause) ?? "Could not rename that document.");
      } finally {
        setSavingId(null);
      }
    },
    [onStatus, renameDocument],
  );

  const runFolder = useCallback(
    async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
      try {
        await action();
        return true;
      } catch (cause) {
        onStatus?.(apiErrorMessage(cause) ?? fallback);
        return false;
      }
    },
    [onStatus],
  );

  const cancelPreviewHide = useCallback(() => {
    window.clearTimeout(pagePreviewHideTimer.current);
    pagePreviewHideTimer.current = undefined;
  }, []);

  /** Close it now: the pointer is elsewhere, or the list moved under it. */
  const hidePagePreview = useCallback(() => {
    window.clearTimeout(pagePreviewTimer.current);
    cancelPreviewHide();
    pagePreviewIcon.current = null;
    setPagePreview(null);
  }, [cancelPreviewHide]);

  /** Is the pointer inside `element`, as of the last place it was seen? */
  const pointerOver = useCallback((element: Element | null): boolean => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const { x, y } = pagePreviewPointer.current;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }, []);

  /** Is the pointer holding the preview open: on the sheet it came from, or on the box? */
  const pointerHoldsPreview = useCallback(
    () =>
      pointerOver(pagePreviewIcon.current) ||
      pointerOver(document.querySelector(".notes-doc-preview")),
    [pointerOver],
  );

  /** Close it shortly, unless the pointer is on the sheet or has reached the box. */
  const releasePagePreview = useCallback(() => {
    cancelPreviewHide();
    pagePreviewHideTimer.current = window.setTimeout(() => {
      if (pointerHoldsPreview()) return;
      hidePagePreview();
    }, PAGE_PREVIEW_HIDE_DELAY_MS);
  }, [cancelPreviewHide, hidePagePreview, pointerHoldsPreview]);

  // Where the pointer is decides whether the preview lives, so the whole window is
  // watched while one can be open. Nothing here is trusted to a mouseenter or a
  // mouseleave: only the coordinates, against the two boxes that hold it.
  //
  // While the tab is hidden there is nothing to watch for: the preview is closed
  // with the tab (see the effect below), and following the pointer across the PDF
  // view would only measure boxes that are not drawn.
  useEffect(() => {
    if (!visible) return;
    const onMove = (event: MouseEvent) => {
      pagePreviewPointer.current = { x: event.clientX, y: event.clientY };
      if (pointerHoldsPreview()) {
        cancelPreviewHide();
        return;
      }
      // Off both: a preview still waiting to open is abandoned, and one already
      // open starts closing.
      window.clearTimeout(pagePreviewTimer.current);
      if (pagePreviewOpen.current) releasePagePreview();
    };
    /* A press is the reader's decision, not a pointer in transit.
     *
     * The grace period a move is given exists for the walk from the thumbnail onto
     * the card: the pointer leaves the icon and arrives on the box a moment later.
     * A press outside both is something else — the reader is done with the box —
     * and measuring it on the same clock made the card outlive the click that
     * dismissed it, standing over whatever that click had just opened for a
     * quarter of a second. So the press away hides it now; a press on the card, or
     * on the thumbnail it came from, is still the card's.
     */
    const onPress = (event: MouseEvent) => {
      pagePreviewPointer.current = { x: event.clientX, y: event.clientY };
      if (pointerHoldsPreview()) {
        cancelPreviewHide();
        return;
      }
      hidePagePreview();
    };
    // The pointer left the window altogether, and there will be no move to say so.
    const onLeaveWindow = () => {
      if (pagePreviewOpen.current) releasePagePreview();
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mousedown", onPress, true);
    document.addEventListener("mouseleave", onLeaveWindow);
    return () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mousedown", onPress, true);
      document.removeEventListener("mouseleave", onLeaveWindow);
    };
  }, [visible, cancelPreviewHide, hidePagePreview, pointerHoldsPreview, releasePagePreview]);

  pagePreviewOpen.current = pagePreview !== null;

  // Escape puts the preview away while the pointer is still on it. The key is
  // taken here, in front of the library's other layers, so one press closes
  // the popover and leaves the event log where it was. A field keeps the key:
  // Escape there still cancels the name or the filter. Hidden, the tab has no
  // preview and no claim on the key: it belongs to the viewer.
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !pagePreviewOpen.current) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;
      event.preventDefault();
      event.stopPropagation();
      hidePagePreview();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [hidePagePreview, visible]);

  /**
   * The tab has left the row: the layers that follow the pointer go with it.
   *
   * A row's menu, the tag popover, the tag manager and the pages preview are
   * portalled to the window's body, where the `display: none` that hides the tab
   * cannot reach them: left open, they would stand over the PDF view the reader
   * went back to, and their own Escape handlers would take the key from the page.
   * They are the pointer's, not the reader's — a press that leaves the tab puts
   * them away anyway — so they are closed here, while everything the tab is about
   * (the selected document, the folded folders, the filter, the split and the
   * lists' scroll) stays exactly as it was.
   */
  useEffect(() => {
    if (visible) return;
    setMenu(null);
    setAssignment(null);
    setTagManagerAnchor(null);
    hidePagePreview();
  }, [visible, hidePagePreview]);

  /**
   * The folds the reader opened are remembered; the panel just draws them late.
   *
   * `foldsRevealSignal` is the PDF overlay's "shown" flag. While the panel is down
   * the column draws every folder shut — rows nobody is looking at need not be
   * mounted — and when it is raised the folds are put back `FOLDS_REVEAL_MS` later,
   * which is the length of the panel's own slide (see `PdfDocumentsPanel`). The
   * panel therefore arrives empty and then opens at the place the reader left it,
   * rather than dragging a wall of rows and thumbnails across the page with it.
   *
   * `openFolders` itself is never touched: this is a question of when the folds are
   * drawn, not of which ones the reader chose.
   */
  const [foldsRevealed, setFoldsRevealed] = useState(foldsRevealSignal === undefined);
  useEffect(() => {
    if (foldsRevealSignal === undefined) {
      setFoldsRevealed(true);
      return;
    }
    if (!foldsRevealSignal) {
      // Read the place while the rows are still drawn: the next render shuts them,
      // and a short list has no scroll offset to speak of.
      listScrollTop.current = docScrollRef.current?.scrollTop ?? listScrollTop.current;
      setFoldsRevealed(false);
      return;
    }
    const timer = window.setTimeout(() => setFoldsRevealed(true), FOLDS_REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [foldsRevealSignal]);

  // Put the reader back where they were once the folds are drawn again. A layout
  // effect, because the rows' heights are what the offset means and a paint later
  // is a paint the reader sees the top of the list in.
  useLayoutEffect(() => {
    const scroller = docScrollRef.current;
    if (!scroller || !foldsRevealed) return;
    if (scroller.scrollTop !== listScrollTop.current) scroller.scrollTop = listScrollTop.current;
  }, [foldsRevealed]);

  /**
   * A press on the page puts the panel away.
   *
   * The overlay is a drawer: once the reader is working on the paper, the library
   * has done its job, so a press anywhere outside it closes it — the light
   * dismissal the popovers already have, on the press rather than the click so the
   * panel is gone before the page answers.
   *
   * Three presses are kept:
   *
   * - the button that raised the panel (`[data-overlay-toggle]`): it toggles on its
   *   own click, and dismissing here as well would shut the panel on the press and
   *   open it again on the click;
   * - the panel itself, seam included (`.pdf-documents-pane`);
   * - anything the column itself is showing over the page — a row's menu, the tag
   *   popover, the tag manager, the page preview, the tag suggestions. The first
   *   press belongs to that layer, which puts itself away; the panel waits for the
   *   next one, one layer at a time the way Escape steps back.
   *
   * A right-button press is not a dismissal: it opens a menu, and the menu is the
   * answer the reader asked for.
   */
  useEffect(() => {
    if (!visible || !onDismiss) return;
    const onPress = (event: MouseEvent) => {
      if (event.button !== 0) return;
      if (menu || assignment || tagManagerAnchor || pagePreview) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".pdf-documents-pane, .tag-suggestions, [data-overlay-toggle]")) return;
      onDismiss();
    };
    window.addEventListener("mousedown", onPress, true);
    return () => window.removeEventListener("mousedown", onPress, true);
  }, [assignment, menu, onDismiss, pagePreview, tagManagerAnchor, visible]);

  useEffect(
    () => () => {
      window.clearTimeout(pagePreviewTimer.current);
      window.clearTimeout(pagePreviewHideTimer.current);
    },
    [],
  );

  const remove = useCallback(
    async (document: PdfDocumentListItem) => {
      try {
        await deleteDocument(document.id).unwrap();
        // The list's place was this document's; a row that is gone must not leave a
        // memory behind for an id nobody can select again.
        forgetNotesListPlace(document.id);
        onDocumentDeleted?.(document);
      } catch (cause) {
        onStatus?.(apiErrorMessage(cause) ?? "Could not delete that document.");
      }
    },
    [deleteDocument, onDocumentDeleted, onStatus],
  );

  /**
   * Take this row as the source a paste will copy from.
   *
   * Nothing is written: the document is remembered in `documentTagClipboard.ts`,
   * which outlives this menu and this tab, so the next right-click anywhere in
   * the rail can make its document carry this one's tags.
   */
  const copyTags = useCallback(
    (document: PdfDocumentListItem) => {
      copyDocumentTags({ documentId: document.id, documentName: document.name });
      onStatus?.(`Copied ${tagCountLabel(document.tags.length)} from “${document.name}”.`);
    },
    [onStatus],
  );

  /**
   * Replace this row's tags with the copied document's.
   *
   * One command, not a diff of two requests: `CopyPdfTagsCommand` reads the
   * source and writes both halves of the overwrite in one transaction, so a
   * failed paste leaves the target exactly as it was instead of half-emptied.
   * The copy is a document rather than a frozen set of ids, so a tag added to the
   * source after the copy is part of what lands here.
   */
  const pasteTags = useCallback(
    async (document: PdfDocumentListItem) => {
      const copied = copiedDocumentTags();
      if (!copied) return;
      try {
        await copyPdfTags({ id: document.id, from_document_id: copied.documentId }).unwrap();
        onStatus?.(`Pasted the tags of “${copied.documentName}” onto “${document.name}”.`);
      } catch (cause) {
        onStatus?.(apiErrorMessage(cause) ?? "Could not paste the tags.");
      }
    },
    [copyPdfTags, onStatus],
  );

  // A deleted document must not leave a field or a menu pointing at a row that
  // is gone.
  useEffect(() => {
    if (renamingId !== null && !documents.some((document) => document.id === renamingId)) {
      setRenamingId(null);
    }
    if (menu && !documents.some((document) => document.id === menu.document.id)) {
      setMenu(null);
    }
    if (assignment && !documents.some((document) => document.id === assignment.document.id)) {
      setAssignment(null);
    }
  }, [assignment, documents, menu, renamingId]);

  // F2 and Enter open the same rename field as the row's menu. The key is the
  // column's: a row that has focus, or a press in the column that left focus on
  // the page. A text field, a folder control, the header buttons and the strips
  // pane keep Enter for themselves. Hidden, the column is not the tab on screen
  // and the key is the viewer's: Enter on a page must not rename a document the
  // reader cannot see.
  useEffect(() => {
    if (!visible) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      documentsColumnActive.current =
        target instanceof Node && (sectionRef.current?.contains(target) ?? false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const id = renameTargetFromKey(event, {
        column: sectionRef.current,
        columnActive: documentsColumnActive.current,
        blocked: menu !== null || assignment !== null || tagManagerAnchor !== null,
        selectedId: selectedDocument?.id ?? null,
        visibleIds: new Set(visibleDocuments.map((document) => document.id)),
      });
      if (id === null) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedId(id);
      setRenamingId(id);
      setOpenFolders((current) => {
        const folder = documentFolders.find((entry) => entry.pdf_document_ids.includes(id));
        const key = folder ? folder.id : "ungrouped";
        if (current.has(key)) return current;
        const next = new Set(current);
        next.add(key);
        return next;
      });
      hidePagePreview();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    assignment,
    documentFolders,
    hidePagePreview,
    menu,
    selectedDocument,
    tagManagerAnchor,
    visible,
    visibleDocuments,
  ]);

  const openDocumentMenu = (event: ReactMouseEvent, document: PdfDocumentListItem) => {
    // The field keeps the native menu: copy and paste is what a text field's
    // right-click is for.
    if (event.target instanceof Element && event.target.closest("input, textarea")) return;
    event.preventDefault();
    event.stopPropagation();
    // The menu is for this row. Selection stays on the document the last click
    // chose, so the highlight and the strips beside it do not move.
    hidePagePreview();
    setMenu({ document, x: event.clientX, y: event.clientY });
  };

  /**
   * Resting on the first-page preview in a row offers that document's pages after
   * a moment, starting at that thumbnail.
   *
   * Only that little sheet: hovering the name or the date stays a plain
   * highlight, and a large preview opening whenever the pointer crossed a name on
   * its way to the strips would be noise. A box already open for this document
   * keeps its place rather than jumping to a pointer that came back to it.
   */
  const previewFor = (document: PdfDocumentListItem) => ({
    onMouseEnter: (event: ReactMouseEvent) => {
      pagePreviewIcon.current = event.currentTarget as HTMLElement;
      pagePreviewPointer.current = { x: event.clientX, y: event.clientY };
      cancelPreviewHide();
      // Another document's pages are the wrong pages to still be showing: close
      // them now rather than leave them up for the delay the new one takes.
      setPagePreview((current) =>
        current && current.path !== document.file_path ? null : current,
      );
      window.clearTimeout(pagePreviewTimer.current);
      pagePreviewTimer.current = window.setTimeout(() => {
        const icon = pagePreviewIcon.current?.getBoundingClientRect();
        const { x, y } = icon
          ? { x: icon.right + PAGE_PREVIEW_GAP_PX, y: icon.top }
          : pagePreviewPointer.current;
        setPagePreview((current) =>
          current && current.path === document.file_path ? current : { path: document.file_path, x, y },
        );
      }, PAGE_PREVIEW_DELAY_MS);
    },
  });

  return (
    <>
      <section
        className="notes-documents"
        aria-label="Documents"
        ref={setSection}
        style={width != null ? { width } : undefined}
      >
        {/* Right edge. The Library draws it between this column and the notes;
            the PDF view draws its own on the frame, and passes no handler. */}
        {onResizeStart && (
          <div
            className="notes-documents-resizer"
            onPointerDown={onResizeStart}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the documents rail"
            title="Drag to resize"
          />
        )}

        <header className="notes-head">
          <span className="notes-head-actions">
            {/* A PDF that is not in the library yet. It is the filesystem half of
                "open a PDF": the toolbar's Open PDF raises this library, and this
                button is how a file joins it — imported, because the copy in the
                library is the app's and the reader's own file stays where it was.
                First in the row, ahead of the folder, the tag manager and the
                filter, because it is the one control here that brings something
                *in*. */}
            <button
              type="button"
              className="ghost notes-head-button is-labeled"
              title="Import a PDF from disk"
              aria-label="Import PDF"
              onClick={() => openPicker()}
            >
              <FilePlus size={14} aria-hidden />
              <span className="notes-head-button-label">Import PDF</span>
            </button>
            <button
              type="button"
              className="ghost notes-head-button"
              title="New document folder"
              aria-label="New document folder"
              onClick={() => setCreatingFolder(true)}
            >
              <FolderPlus size={16} aria-hidden />
            </button>
            <button
              ref={tagManagerButtonRef}
              type="button"
              className="ghost notes-head-button"
              title="Manage tags and tag folders"
              aria-label="Manage tags"
              onClick={() => setTagManagerAnchor((current) => (current ? null : tagManagerButtonRef.current))}
            >
              <TagIcon size={16} aria-hidden />
            </button>
            {/* The filter itself: a field you type a tag into, the way the
                reference project's `/tags` search works. */}
            <TagFilterInput tags={allTags} disabled={allTags.length === 0} onPick={setFilterTagId} />
          </span>
        </header>

        {filterTag && (
          <div className="notes-tag-filter" aria-label="Active tag filter">
            <button
              type="button"
              className="tag-chip is-filter"
              onClick={() => setFilterTagId(null)}
              title={`Stop filtering by ${filterTag.name}`}
            >
              {filterTag.name}
              <X size={11} aria-hidden />
            </button>
            <button type="button" className="notes-tag-clear" onClick={() => setFilterTagId(null)}>
              Clear
            </button>
          </div>
        )}

        {creatingFolder && (
          <form
            className="notes-tag-filter"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              const field = new FormData(event.currentTarget as HTMLFormElement).get("name");
              const name = typeof field === "string" ? field.trim() : "";
              if (!name) return;
              void runFolder(
                () => createFolder({ name }).unwrap(),
                "Could not create that folder.",
              ).then((created) => {
                if (created) setCreatingFolder(false);
              });
            }}
          >
            <div className="notes-tag-search">
              <input
                name="name"
                className="notes-tag-search-field"
                aria-label="Folder name"
                placeholder="Folder name"
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === "Escape") setCreatingFolder(false);
                }}
              />
            </div>
          </form>
        )}

        {isLoading && documents.length === 0 && <p className="notes-message">Loading…</p>}
        {errorMessage && <p className="notes-message is-error">{errorMessage}</p>}
        {!isLoading && !errorMessage && documents.length === 0 && (
          <p className="notes-message">
            No saved strips yet. Park a strip in the PDF tab, right-click it and choose{" "}
            <strong>Save note</strong>.
          </p>
        )}
        {!isLoading && !errorMessage && documents.length > 0 && visibleDocuments.length === 0 && (
          <p className="notes-message">No document carries this tag.</p>
        )}

        {(visibleDocuments.length > 0 || documentFolders.length > 0) && (
          <div
            className="notes-doc-scroll"
            ref={docScrollRef}
            onScroll={(event) => {
              // Only the reader's own scrolling counts: letting the rows go clamps
              // the box to the top, and that event is not a place to come back to.
              if (foldsRevealed) listScrollTop.current = event.currentTarget.scrollTop;
              hidePagePreview();
            }}
          >
            <DocumentFolderBoard
              folders={folderSections}
              ungrouped={ungroupedDocuments}
              allDocumentIds={documents.map((document) => document.id)}
              filtering={filtering}
              open={foldsRevealed ? openFolders : NO_FOLDS}
              renamingFolderId={renamingFolderId}
              onToggle={(id) => {
                setOpenFolders((current) => {
                  const next = new Set(current);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              onExpand={(id) => {
                setOpenFolders((current) => {
                  if (current.has(id)) return current;
                  const next = new Set(current);
                  next.add(id);
                  return next;
                });
              }}
              onReorderFolders={(ids) => {
                void runFolder(
                  () => reorderFolders({ pdf_document_folder_ids: ids }).unwrap(),
                  "Could not reorder folders.",
                );
              }}
              onReorderMembers={(folderId, ids) => {
                void runFolder(
                  () => reorderMembers({ id: folderId, pdf_document_ids: ids }).unwrap(),
                  "Could not reorder documents.",
                );
              }}
              onAssign={(folderId, documentId, index) => {
                void runFolder(
                  () => assignDocuments({ id: folderId, pdf_document_ids: [documentId], index }).unwrap(),
                  "Could not file that document.",
                );
              }}
              onRemove={(folderId, documentId) => {
                void runFolder(
                  () => removeDocuments({ id: folderId, pdf_document_ids: [documentId] }).unwrap(),
                  "Could not take that document out of the folder.",
                );
              }}
              onReorderDocuments={(ids) => void reorder(ids)}
              onBeginRename={(id) => setRenamingFolderId(id)}
              onCommitRename={(id, name) => {
                void runFolder(
                  () => renameFolder({ id, name }).unwrap(),
                  "Could not rename that folder.",
                ).then((renamed) => {
                  if (renamed) setRenamingFolderId(null);
                });
              }}
              onCancelRename={() => setRenamingFolderId(null)}
              onDeleteFolder={(id) => {
                void runFolder(
                  () => deleteFolder(id).unwrap(),
                  "Could not delete that folder.",
                );
              }}
              renderDocument={(document) => {
                const active = document.id === selectedDocument?.id;
                const renaming = document.id === renamingId;
                const pathTitle = document.original_path ?? document.file_path;
                if (renaming) {
                  return (
                    <div
                      className={`notes-doc is-renaming${active ? " is-active" : ""}`}
                      data-document-id={document.id}
                      title={pathTitle}
                      onContextMenu={(event) => openDocumentMenu(event, document)}
                    >
                      <DocumentThumbnail
                        filePath={document.file_path}
                        noteCount={document._count?.notes ?? 0}
                      />
                      <div className="notes-doc-label">
                        <DocumentRename
                          name={document.name}
                          busy={savingId === document.id}
                          onSave={(name) => void rename(document.id, name)}
                          onCancel={() => setRenamingId(null)}
                        />
                        <DocumentMeta document={document} />
                      </div>
                    </div>
                  );
                }
                return (
                  <button
                    type="button"
                    className={`notes-doc${active ? " is-active" : ""}`}
                    data-document-id={document.id}
                    onClick={() => {
                      setSelectedId(document.id);
                      onSelectDocument?.(document);
                    }}
                    onContextMenu={(event) => openDocumentMenu(event, document)}
                    aria-pressed={active}
                    onDoubleClick={() => {
                      hidePagePreview();
                      onOpenDocument(document);
                    }}
                  >
                    <DocumentThumbnail
                      filePath={document.file_path}
                      noteCount={document._count?.notes ?? 0}
                      {...previewFor(document)}
                    />
                    <DocumentLabel document={document} />
                  </button>
                );
              }}
            />
          </div>
        )}
      </section>

      {notes?.(selectedDocument)}

      {pagePreview && (
        <DocumentPagePreview
          filePath={pagePreview.path}
          x={pagePreview.x}
          y={pagePreview.y}
        />
      )}

      {tagManagerAnchor && (
        <TagManagerPopover anchor={{ element: tagManagerAnchor }} onClose={() => setTagManagerAnchor(null)} />
      )}

      {assignment && (
        <DocumentTagsPopover
          document={assignment.document}
          anchor={{ x: assignment.x, y: assignment.y }}
          onClose={() => setAssignment(null)}
        />
      )}

      {menu && (
        <DocumentContextMenu
          x={menu.x}
          y={menu.y}
          name={menu.document.name}
          stripCount={menu.document._count?.notes ?? 0}
          onOpen={() => {
            const document = menu.document;
            setMenu(null);
            onOpenDocument(document);
          }}
          onOpenInNewWindow={
            onOpenDocumentInNewWindow
              ? () => {
                  const document = menu.document;
                  setMenu(null);
                  onOpenDocumentInNewWindow(document);
                }
              : undefined
          }
          onOpenInLibrary={
            onOpenDocumentInLibrary
              ? () => {
                  const document = menu.document;
                  setMenu(null);
                  onOpenDocumentInLibrary(document);
                }
              : undefined
          }
          onRename={() => {
            setRenamingId(menu.document.id);
            setMenu(null);
          }}
          onTags={() => {
            setAssignment({ document: menu.document, x: menu.x, y: menu.y });
            setMenu(null);
          }}
          tagCount={menu.document.tags.length}
          // Read when the menu opens, so the item names the copy that is waiting
          // for it — or says there is none.
          pasteSource={copiedDocumentTags()?.documentName ?? null}
          onCopyTags={() => {
            const document = menu.document;
            setMenu(null);
            copyTags(document);
          }}
          onPasteTags={() => {
            const document = menu.document;
            setMenu(null);
            void pasteTags(document);
          }}
          onDelete={() => {
            const document = menu.document;
            setMenu(null);
            void remove(document);
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
});

/**
 * The document F2 or Enter should rename, read off the key's target.
 *
 * The row carries `data-document-id`. Focus can also sit on the sortable wrapper
 * around that row, which is why the id is read from a child when the key did not
 * land on the row itself.
 */
function renameTargetFromKey(
  event: KeyboardEvent,
  scope: {
    column: HTMLElement | null;
    columnActive: boolean;
    blocked: boolean;
    selectedId: number | null;
    visibleIds: ReadonlySet<number>;
  },
): number | null {
  const target = event.target;
  if (!(target instanceof Element)) return null;
  const marked = readDocumentId(target.closest<HTMLElement>("[data-document-id]"));
  const nested = readDocumentId(
    target.closest(".notes-sortable-row")?.querySelector<HTMLElement>("[data-document-id]"),
  );
  const control = target.closest("button, a");
  return documentIdForRenameShortcut({
    key: event.key,
    repeat: event.repeat,
    composing: event.isComposing,
    meta: event.metaKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
    inColumn: scope.column?.contains(target) ?? false,
    focusOnPage: target === document.body || target === document.documentElement,
    columnActive: scope.columnActive,
    blocked: scope.blocked,
    foreignControl: control !== null && !control.classList.contains("notes-doc"),
    editing: target.closest("input, textarea, select, [contenteditable='true']") !== null,
    rowId: marked ?? nested,
    selectedId: scope.selectedId,
    isVisible: (id) => scope.visibleIds.has(id),
  });
}

function readDocumentId(element: HTMLElement | null | undefined): number | null {
  if (!element) return null;
  const id = Number(element.dataset.documentId);
  return Number.isInteger(id) ? id : null;
}

/** "1 tag" / "3 tags", for the status line a copy or a paste reports. */
function tagCountLabel(count: number): string {
  return `${count} ${count === 1 ? "tag" : "tags"}`;
}

/** The name and the saved time, shared by the row and the drag preview. */
function DocumentLabel({ document }: { document: PdfDocumentListItem }) {
  return (
    <span className="notes-doc-label">
      <span className="notes-doc-name">{document.name}</span>
      <DocumentTags tags={document.tags} />
      <DocumentMeta document={document} />
    </span>
  );
}

/** Up to three tags as chips, with the remainder counted. */
function DocumentTags({ tags }: { tags: PdfDocumentListItem["tags"] }) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, 3);
  const hidden = tags.length - shown.length;
  return (
    <span className="notes-doc-tags">
      {shown.map((tag) => (
        <span key={tag.id} className="tag-chip" title={tag.name}>
          {tag.name}
        </span>
      ))}
      {hidden > 0 && (
        <span className="tag-chip is-more" title={tags.slice(3).map((tag) => tag.name).join(", ")}>
          +{hidden}
        </span>
      )}
    </span>
  );
}

function DocumentMeta({ document }: { document: PdfDocumentListItem }) {
  return (
    <span className="notes-doc-meta">
      <span className="notes-doc-time">{formatSavedAt(document.created_at)}</span>
    </span>
  );
}

/**
 * The name, replaced: the field sits where the text was, and Save and Cancel
 * sit on the line under it. Nothing is written until Save (or Enter); Escape and Cancel put
 * the text back. A click away does neither, so a half-typed name is not lost
 * and is not sent by accident.
 */
function DocumentRename({
  name,
  busy,
  onSave,
  onCancel,
}: {
  name: string;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const trimmed = draft.trim();
  const unchanged = trimmed === name;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy || trimmed.length === 0 || unchanged) return;
    onSave(trimmed);
  };

  return (
    <form className="notes-doc-rename" onSubmit={submit}>
      <input
        className="notes-doc-rename-field"
        value={draft}
        autoFocus
        maxLength={512}
        aria-label="Document name"
        disabled={busy}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      <span className="notes-doc-rename-actions">
        <button
          type="submit"
          className="notes-doc-rename-save"
          disabled={busy || trimmed.length === 0 || unchanged}
        >
          Save
        </button>
        <button type="button" className="notes-doc-rename-cancel" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </span>
    </form>
  );
}
