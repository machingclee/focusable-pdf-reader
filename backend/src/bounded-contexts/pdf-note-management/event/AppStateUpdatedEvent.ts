import { CONTEXT_PDF_NOTES_MANAGEMENT } from "../../constants.ts";
import { BoundedContext, DomainEvent, Payload } from "@machingclee/express-cqrs";

/** The singleton settings row was patched. Null is a column that is unset. */
@BoundedContext(CONTEXT_PDF_NOTES_MANAGEMENT)
@Payload({
  notesPanelWidth: "number | null",
  eventLogPanelWidth: "number | null",
  notesDocumentsWidth: "number | null",
  openedPdfDocumentIds: "number[]",
  activeOpenedPdfDocumentId: "number | null",
  libraryPdfDocumentIds: "number[]",
  activeLibraryPdfDocumentId: "number | null",
})
export class AppStateUpdatedEvent extends DomainEvent {
  constructor(
    readonly notesPanelWidth: number | null,
    readonly eventLogPanelWidth: number | null,
    readonly notesDocumentsWidth: number | null,
    readonly openedPdfDocumentIds: number[],
    readonly activeOpenedPdfDocumentId: number | null,
    readonly libraryPdfDocumentIds: number[] = [],
    readonly activeLibraryPdfDocumentId: number | null = null,
  ) {
    super();
  }
}
