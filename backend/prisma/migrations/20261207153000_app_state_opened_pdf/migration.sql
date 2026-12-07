-- Replace app_state.last_opened_pdf_document_id with the ordered
-- app_state_opened_pdf table so the app remembers all open tabs left-to-right.

CREATE TABLE "app_state_opened_pdf" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "app_state_id" INTEGER NOT NULL DEFAULT 1,
    "pdf_document_id" INTEGER NOT NULL,
    "ordering" INTEGER NOT NULL,
    CONSTRAINT "app_state_opened_pdf_app_state_id_fkey"
        FOREIGN KEY ("app_state_id") REFERENCES "app_state" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "app_state_opened_pdf_pdf_document_id_fkey"
        FOREIGN KEY ("pdf_document_id") REFERENCES "pdf_document" ("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "app_state_opened_pdf" ("app_state_id", "pdf_document_id", "ordering")
SELECT "id", "last_opened_pdf_document_id", 0
FROM "app_state"
WHERE "last_opened_pdf_document_id" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "pdf_document" WHERE "pdf_document"."id" = "app_state"."last_opened_pdf_document_id"
  );

CREATE TABLE "new_app_state" (
    "id" INTEGER NOT NULL PRIMARY KEY,
    "notes_panel_width" INTEGER,
    "event_log_panel_width" INTEGER,
    "notes_documents_width" INTEGER,
    "updated_at" REAL NOT NULL,
    CONSTRAINT "app_state_id_singleton" CHECK ("id" = 1)
);

INSERT INTO "new_app_state" (
    "id",
    "notes_panel_width",
    "event_log_panel_width",
    "notes_documents_width",
    "updated_at"
)
SELECT
    "id",
    "notes_panel_width",
    "event_log_panel_width",
    "notes_documents_width",
    "updated_at"
FROM "app_state";

DROP TABLE "app_state";
ALTER TABLE "new_app_state" RENAME TO "app_state";

CREATE INDEX "app_state_id_idx" ON "app_state"("id");
CREATE UNIQUE INDEX "app_state_opened_pdf_pdf_document_id_key" ON "app_state_opened_pdf"("pdf_document_id");
CREATE INDEX "app_state_opened_pdf_app_state_id_ordering_idx" ON "app_state_opened_pdf"("app_state_id", "ordering");
