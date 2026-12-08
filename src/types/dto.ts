/**
 * The backend's data shapes.
 *
 * Moved out of the old `api.ts` client and kept free of any transport code: the
 * RTK Query slices, the components and the tests all read these, and nothing
 * here knows how a request is made.
 */

export type PdfDocument = {
  id: number;
  name: string;
  /**
   * The app's own copy of the file: `library/<sha256>.pdf` under the app data
   * folder. This is what the app reads, so the original may move or go away.
   */
  file_path: string;
  /** pdf.js fingerprint of the file, recorded when it was opened. */
  fingerprint: string | null;
  page_count: number | null;
  /** sha256 of the PDF; null for a document whose file was never copied into the library. */
  content_hash: string | null;
  /** Where the PDF was imported from. Display only. */
  original_path: string | null;
  /** Position in the notes document list. 0 is first. */
  ordering: number;
  /** Unix epoch milliseconds. */
  created_at: number;
};

export type NoteFolder = {
  id: number;
  pdf_document_id: number;
  name: string;
  /** Position among the document's folders. 0 is first. */
  ordering: number;
  /** Unix epoch milliseconds. */
  created_at: number;
};

export type NoteFolderWithNotes = NoteFolder & { notes: Note[] };

export type Note = {
  id: number;
  /** The document it belongs to, which survives leaving every folder. */
  pdf_document_id: number;
  /** The folder it sits in, or null when it sits in none. */
  note_folder_id: number | null;
  /** Position among the strips that share its home: a folder, or no folder. */
  ordering: number;
  /** 1-based, same as `data-page` in the viewer. */
  page_number: number;
  /** Page-local position in PDF points, so zoom does not matter. */
  top: number;
  height: number;
  left: number;
  width: number;
  page_width: number;
  page_height: number;
  /** First ~200 characters: list label and backup locator. */
  text_excerpt: string | null;
  /** Markdown. */
  remark: string;
  /**
   * Whether the writing under the preview is shown. A new note starts open.
   * Folded, the preview stays: a note that only exists as a reference has no
   * writing to put the control on.
   */
  expanded: boolean;
  /**
   * JSON list of yellow marks on the preview. Each mark is `{ x0, x1, y, size }`
   * in PDF points: the horizontal ends, the top edge from the top of the page,
   * and the thickness. `"[]"` when the preview is unmarked.
   */
  highlights: string;
  /**
   * JSON list of the document's annotations on this strip's page. Each pin is
   * `{ id, x, y, text }` in PDF points: the pin's top-left corner, and the text
   * the reader wrote. `"[]"` when that page has none.
   *
   * They belong to the document, like `highlights`, so a pin drawn on the page is
   * what the card's preview paints — there is no second request behind a card.
   */
  annotations: string;
  /** Unix epoch milliseconds. */
  created_at: number;
  /** Only present on `/notes` responses. */
  pdf_document?: { id: number; name: string; file_path: string };
};

export type PdfDocumentWithNotes = PdfDocument & { notes: Note[] };

/**
 * A strip that names its document, as both `GET /notes` and
 * `GET /notes/:id` answer it. The nested card a `[note:<id>]`
 * reference renders needs the document's name and file: the note it points at
 * may live in another PDF, and the card paints that strip's band.
 */
export type NoteWithDocument = Note & {
  pdf_document: { id: number; name: string; file_path: string };
};

/**
 * One piece of text pinned to a point on a page of a PDF.
 *
 * The document owns it, the same way it owns its highlighted strokes: deleting
 * the PDF deletes its annotations. `x` and `y` are the pin's top-left corner in
 * PDF points, `y` from the top of that page, so it stays on its words at any
 * zoom. The id is what a `[annotation:<id>]` reference in a note points at.
 */
export type Annotation = {
  id: number;
  pdf_document_id: number;
  /** 1-based, same as `data-page` in the viewer. */
  page_number: number;
  x: number;
  y: number;
  /**
   * Width of the content in PDF points.
   *
   * The reader drags the content's edge, and this is what they chose: the markdown
   * inside wraps to it, on the page and in a note's preview alike.
   */
  width: number;
  /**
   * Type size of the writing in PDF points.
   *
   * The reader takes it up and down from the pin's menu, and the row keeps the
   * answer: the page, a note's preview and the exported picture all paint the
   * writing at this size.
   */
  font_size: number;
  /**
   * Markdown — the same writing a note holds.
   *
   * Rendered by the note card's own pipeline (`MarkdownNote`), so an annotation can
   * point at a note (`[note:<id>]`), point at another annotation, and hold a picture
   * whose width it can drag.
   */
  text: string;
  /** Unix epoch milliseconds. */
  created_at: number;
};

/**
 * One annotation with the document it belongs to, as `GET /annotations/:id`
 * answers it. A reference may be read in a note of another PDF, so this row has
 * to name where the pin lives on its own.
 */
export type AnnotationWithDocument = Annotation & {
  pdf_document: { id: number; name: string; file_path: string };
};

/** `POST /pdf-documents/:id/annotations`: where the pin goes, and what it says. */
export type NewAnnotationInput = {
  page_number: number;
  x: number;
  y: number;
  /** Content width in PDF points. Omitted, the server's default is used. */
  width?: number;
  /** Type size of the writing in PDF points. Omitted, the server's default is used. */
  font_size?: number;
  text: string;
};

/**
 * `PATCH /annotations/:id`: the writing of one pin, or where it stands.
 *
 * A retype names `text` alone. A move names `page_number`, `x` and `y` together —
 * a pin is a point, and half a placement is not a place. Both are one row and one
 * undo step.
 */
export type UpdateAnnotationInput = {
  id: number;
  /**
   * The document whose cached list this write is patched into.
   *
   * A cache key, not part of the request: the endpoint strips it from the body and
   * uses it to write the change into `listDocumentAnnotations` before the server
   * answers. Omitted, the cache is left to the refetch.
   */
  documentId?: number;
  text?: string;
  page_number?: number;
  x?: number;
  y?: number;
  /** Type size of the writing in PDF points, when the reader takes it up or down. */
  font_size?: number;
  width?: number;
};

/** A folder that groups tags. It is not the notes `folder`, which groups strips. */
export type PdfTagFolder = {
  id: number;
  name: string;
  /** Position among the tag folders, 0 first. */
  ordering: number;
  /** Unix epoch milliseconds. */
  created_at: number;
};

/** A folder that groups documents in the Documents rail. Not a note folder and not a tag folder. */
export type PdfDocumentFolder = {
  id: number;
  name: string;
  /** Position among the document folders, 0 first. */
  ordering: number;
  /** Unix epoch milliseconds. */
  created_at: number;
  /** Documents filed in this folder, in drag order. */
  pdf_document_ids: number[];
  document_count: number;
};

/** A tag in the catalogue, with how many documents carry it. */
export type PdfTag = {
  id: number;
  name: string;
  /** The tag folder it sits in, or null for Ungrouped. */
  pdf_tag_folder_id: number | null;
  /** Unix epoch milliseconds. */
  created_at: number;
  document_count: number;
};

/** A tag on a document, as `GET /pdf-documents` carries it. */
export type DocumentTag = {
  id: number;
  name: string;
  pdf_tag_folder_id: number | null;
};

/** A row in the Notes rail, with its tags in catalogue order. */
export type PdfDocumentListItem = PdfDocument & {
  _count?: { notes: number };
  tags: DocumentTag[];
};

export type HealthResponse = {
  status: string;
  pid: number;
  uptimeSeconds: number;
};

export type ResolveDocumentInput = {
  file_path: string;
  /** Defaults to the file name without its extension, on first resolve. */
  name?: string;
  fingerprint?: string;
  page_count?: number;
  /**
   * Write `name` over an existing document's name. Leave false so a name the
   * user edited is not reset to the file name every time the file is opened.
   */
  update_name?: boolean;
  /**
   * This resolve is a window opened beside the current one. The backend then
   * leaves `opened_pdfs` in `app_state` as it was.
   */
  in_new_window?: boolean;
};

/**
 * `POST /pdf-documents/import`: the app's own copies of the PDFs the reader picked.
 *
 * The answer is one document per path, in the same order. Each `file_path` is
 * the library copy the viewer then reads.
 */
export type ImportDocumentInput = {
  source_paths: string[];
  /** Only used when one path is sent and that copy is new. */
  name?: string;
};

export type NewStripInput = {
  pdf_document_id: number;
  /** Omit to append the strip to the document's first folder. */
  note_folder_id?: number;
  page_number: number;
  top: number;
  height: number;
  left: number;
  width: number;
  page_width: number;
  page_height: number;
  text_excerpt?: string;
  remark?: string;
};

export type StripFilter = {
  pdf_document_id?: number;
  page_number?: number;
  /** Only the strips that are in no folder. */
  unfiled?: boolean;
};

/**
 * `PATCH /notes/:id`: every field a write may change, and only those
 * it was given. A resize moves the row without touching its note; a note edit
 * saves without resending the geometry.
 */
export type UpdateStripInput = {
  id: number;
  page_number?: number;
  top?: number;
  height?: number;
  left?: number;
  width?: number;
  page_width?: number;
  page_height?: number;
  /** Null when the band covers no text, which is a real state (a gap, a scan). */
  text_excerpt?: string | null;
  remark?: string;
  /** Show or hide the writing under the preview. The preview itself stays. */
  expanded?: boolean;
  /** The preview's whole mark list, as JSON. Replaces whatever was stored. */
  highlights?: string;
};

/** One opened PDF tab entry in `app_state_opened_pdf`, ordered left to right. */
export type AppStateOpenedPdf = {
  id: number;
  pdf_document_id: number;
  ordering: number;
  is_active: boolean;
  pdf_document: {
    id: number;
    name: string;
    file_path: string;
  };
};

/** The one settings row, as `GET /app-state` answers it. A null column is unset. */
export type AppState = {
  id: number;
  notes_panel_width: number | null;
  event_log_panel_width: number | null;
  /** Width of the Documents rail in the Library tab, in CSS px. */
  notes_documents_width: number | null;
  /** Opened PDF tabs from left to right (`ordering`: 0..n-1). */
  opened_pdfs: AppStateOpenedPdf[];
  /** Library view PDF tabs from left to right (`ordering`: 0..n-1). */
  library_pdfs: AppStateOpenedPdf[];
  updated_at: number;
};

/** `PATCH /app-state` writes only the fields it names. */
export type UpdateAppStateInput = {
  notes_panel_width?: number;
  event_log_panel_width?: number;
  notes_documents_width?: number;
  opened_pdf_document_ids?: number[];
  active_opened_pdf_document_id?: number | null;
  library_pdf_document_ids?: number[];
  active_library_pdf_document_id?: number | null;
};
