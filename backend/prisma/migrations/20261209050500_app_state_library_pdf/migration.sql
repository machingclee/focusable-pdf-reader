-- Add app_state_library_pdf so the Library view remembers its opened PDF tabs,
-- their left-to-right sort order, and which one was last active.

CREATE TABLE "app_state_library_pdf" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "app_state_id" INTEGER NOT NULL DEFAULT 1,
    "pdf_document_id" INTEGER NOT NULL,
    "ordering" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "app_state_library_pdf_app_state_id_fkey"
        FOREIGN KEY ("app_state_id") REFERENCES "app_state" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "app_state_library_pdf_pdf_document_id_fkey"
        FOREIGN KEY ("pdf_document_id") REFERENCES "pdf_document" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "app_state_library_pdf_pdf_document_id_key" ON "app_state_library_pdf"("pdf_document_id");
CREATE INDEX "app_state_library_pdf_app_state_id_ordering_idx" ON "app_state_library_pdf"("app_state_id", "ordering");
