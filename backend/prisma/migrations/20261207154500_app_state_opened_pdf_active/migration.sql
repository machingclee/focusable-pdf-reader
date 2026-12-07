-- Remember which opened PDF tab is actively selected so relaunching the app
-- restores both the tab strip order and the previously active document.

ALTER TABLE "app_state_opened_pdf" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT false;

-- Mark the leftmost existing opened PDF active so upgraded databases keep an active tab.
UPDATE "app_state_opened_pdf"
SET "is_active" = true
WHERE "id" = (
    SELECT "id"
    FROM "app_state_opened_pdf"
    WHERE "app_state_id" = 1
    ORDER BY "ordering" ASC, "id" ASC
    LIMIT 1
);
