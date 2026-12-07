import { baseApi } from "./baseApi";
import type {
  DocumentTag,
  ImportDocumentInput,
  PdfDocument,
  PdfDocumentListItem,
  PdfDocumentWithNotes,
  ResolveDocumentInput,
} from "../../types/dto";

/**
 * `/pdf-documents` as RTK Query endpoints.
 *
 * `getOrCreateDocument` is a query on purpose even though it is a POST: the
 * endpoint *is* an idempotent upsert (the backend keys on `file_path`), so
 * caching it per document means the viewer, the notes panel and a strip save all
 * share one round trip instead of re-resolving on every action.
 */
export const pdfDocumentApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    listDocuments: builder.query<PdfDocumentListItem[], void>({
      query: () => "/pdf-documents",
      providesTags: (result) => [
        { type: "PdfDocument", id: "LIST" },
        ...(result ?? []).map((document) => ({ type: "PdfDocument" as const, id: document.id })),
      ],
    }),

    getOrCreateDocument: builder.query<PdfDocumentWithNotes, ResolveDocumentInput>({
      query: (body) => ({ url: "/pdf-documents/resolve", method: "POST", body }),
      // The list tag stays off this query on purpose. `/resolve` upserts a path
      // whose file is still there, so a subscriber that refetches when the
      // document list is invalidated would recreate a row the reader just
      // deleted. A path whose file is gone is a 404 and writes nothing.
      providesTags: (result) => (result ? [{ type: "PdfDocument", id: result.id }] : []),
    }),

    /**
     * Take picked PDFs into the app's library and answer with the documents
     * that now own the copies, in the same order as `source_paths`.
     *
     * Every path-based way into the app goes through this rather than reading the
     * file the reader chose, which is what makes moving the original harmless.
     * The document list is invalidated because an import can create a row (and
     * because a legacy row's path changes when it is upgraded).
     */
    importDocument: builder.mutation<PdfDocumentWithNotes[], ImportDocumentInput>({
      query: (body) => ({ url: "/pdf-documents/import", method: "POST", body }),
      invalidatesTags: [{ type: "PdfDocument", id: "LIST" }],
    }),

    /**
     * Apply a drag of the notes document list.
     *
     * The cache is patched before the request returns, the same way a folder
     * drag is, so the row does not jump back while the write is in flight.
     */
    reorderDocuments: builder.mutation<PdfDocumentListItem[], { document_ids: number[] }>({
      query: (body) => ({ url: "/pdf-documents/reorder", method: "POST", body }),
      invalidatesTags: [{ type: "PdfDocument", id: "LIST" }],
      async onQueryStarted({ document_ids }, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          pdfDocumentApi.util.updateQueryData("listDocuments", undefined, (draft) => {
            const byId = new Map(draft.map((document) => [document.id, document]));
            const next = document_ids.flatMap((id, ordering) => {
              const document = byId.get(id);
              if (!document) return [];
              document.ordering = ordering;
              return [document];
            });
            draft.splice(0, draft.length, ...next);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),

    /**
     * Remove the document from the library. Folders and strips go with the row,
     * so those lists are invalidated with the document list — the strip tag is
     * the whole type, because a `[note:<id>]` reference anywhere holds one of
     * those strips by id and has to learn it is gone. The row is taken out of
     * the cache before the refetch, and put back if the delete is refused.
     */
    deleteDocument: builder.mutation<void, number>({
      query: (id) => ({ url: `/pdf-documents/${id}`, method: "DELETE" }),
      invalidatesTags: [
        { type: "PdfDocument", id: "LIST" },
        { type: "NoteFolder", id: "LIST" },
        { type: "Note" },
        { type: "PdfDocumentFolder", id: "LIST" },
        { type: "AppState", id: "MAP" },
      ],
      async onQueryStarted(id, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          pdfDocumentApi.util.updateQueryData("listDocuments", undefined, (draft) => {
            const index = draft.findIndex((document) => document.id === id);
            if (index >= 0) draft.splice(index, 1);
          }),
        );
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),

    getHighlights: builder.query<string, number>({
      query: (id) => `/pdf-documents/${id}/highlights`,
      transformResponse: (body: { highlights: string }) => body.highlights,
      providesTags: (_result, _error, id) => [{ type: "PdfDocument", id }],
    }),

    /**
     * Replace the open document's marks.
     *
     * The cache is written before the request returns, so the stroke stays on
     * the page while the save is in flight, and the note previews refetch
     * because they paint the same rows.
     *
     * Every note query goes stale, the whole tag type and not its list: a mark
     * list reaches a card through three queries, and the third one has no list in
     * it. The folder list carries the strips inside folders, the unfiled list the
     * rest, and a `[note:<id>]` reference draws one strip through `GET /notes/:id`
     * — a strip's row, tagged `Note[id]`, which answers with the marks on its own
     * page. Invalidating the lists alone left every nested note painting the page
     * it was fetched with: a card that quotes a card kept its old yellow, which is
     * most visible when the quoted note is folded and the reference is the only
     * copy of its preview on screen. The type is also the only reachable tag: the
     * strips of a document are not known here, and the one being quoted can belong
     * to a document whose lists were never loaded.
     *
     * A nested card that is not mounted is dropped rather than refetched, so it
     * asks again the next time it is drawn (`invalidateEntry` in RTK Query).
     */
    replaceHighlights: builder.mutation<{ highlights: string }, { id: number; highlights: string }>({
      query: ({ id, highlights }) => ({
        url: `/pdf-documents/${id}/highlights`,
        method: "PATCH",
        body: { highlights },
      }),
      invalidatesTags: [
        { type: "Note" },
        { type: "NoteFolder", id: "LIST" },
      ],
      async onQueryStarted({ id, highlights }, { dispatch, queryFulfilled }) {
        const patch = dispatch(pdfDocumentApi.util.updateQueryData("getHighlights", id, () => highlights));
        try {
          await queryFulfilled;
        } catch {
          patch.undo();
        }
      },
    }),

    /**
     * Put tags on a document.
     *
     * The backend writes one assignment row plus its junction row per tag, and
     * skips tags the document already carries, so this is safe to repeat. The
     * tag list is invalidated too: every assignment changes a tag's usage count.
     */
    assignPdfTags: builder.mutation<DocumentTag[], { id: number; pdf_tag_ids: number[] }>({
      query: ({ id, pdf_tag_ids }) => ({
        url: `/pdf-documents/${id}/tags`,
        method: "POST",
        body: { pdf_tag_ids },
      }),
      invalidatesTags: [
        { type: "PdfDocument", id: "LIST" },
        { type: "PdfTag", id: "LIST" },
      ],
    }),

    /** Take tags off a document; the assignment row goes, its junction cascades. */
    unassignPdfTags: builder.mutation<DocumentTag[], { id: number; pdf_tag_ids: number[] }>({
      query: ({ id, pdf_tag_ids }) => ({
        url: `/pdf-documents/${id}/tags`,
        method: "DELETE",
        body: { pdf_tag_ids },
      }),
      invalidatesTags: [
        { type: "PdfDocument", id: "LIST" },
        { type: "PdfTag", id: "LIST" },
      ],
    }),

    /**
     * Copy another document's tags onto this one, replacing what it carried.
     *
     * One command rather than unassign-then-assign from the window: the paste is
     * a single decision, and the server reads the source and writes both halves
     * of the difference in one transaction.
     */
    copyPdfTags: builder.mutation<DocumentTag[], { id: number; from_document_id: number }>({
      query: ({ id, from_document_id }) => ({
        url: `/pdf-documents/${id}/tags/copy`,
        method: "POST",
        body: { from_document_id },
      }),
      invalidatesTags: [
        { type: "PdfDocument", id: "LIST" },
        { type: "PdfTag", id: "LIST" },
      ],
    }),

    renameDocument: builder.mutation<PdfDocument, { id: number; name: string }>({
      query: ({ id, name }) => ({ url: `/pdf-documents/${id}/rename`, method: "PATCH", body: { name } }),
      invalidatesTags: (_result, _error, { id }) => [
        { type: "PdfDocument", id },
        { type: "PdfDocument", id: "LIST" },
      ],
      // The list is what the Notes column is showing. Write the new name into it
      // as soon as the rename lands, so the row does not flash the old one while
      // the tag invalidation refetches.
      async onQueryStarted({ id, name }, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } catch {
          return;
        }
        dispatch(
          pdfDocumentApi.util.updateQueryData("listDocuments", undefined, (draft) => {
            const document = draft.find((item) => item.id === id);
            if (document) document.name = name;
          }),
        );
      },
    }),
  }),
});
