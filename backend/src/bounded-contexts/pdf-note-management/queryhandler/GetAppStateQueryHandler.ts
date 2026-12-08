import {
  QueryHandler,
  type IQueryHandler,
} from "@machingclee/express-cqrs";
import { PrismaUnitOfWork } from "../../../infrastructure/prisma/unitOfWork.ts";
import { GetAppStateQuery } from "../query/GetAppStateQuery.ts";
import type { AppState } from "../types.ts";

/** The singleton settings row. A missing row is the unset shape, not a write. */
const EMPTY: AppState = {
  id: 1,
  notes_panel_width: null,
  event_log_panel_width: null,
  notes_documents_width: null,
  opened_pdfs: [],
  library_pdfs: [],
  updated_at: 0,
};

@QueryHandler(GetAppStateQuery, { inject: [PrismaUnitOfWork] })
export class GetAppStateQueryHandler implements IQueryHandler<GetAppStateQuery, AppState> {
  constructor(private readonly uow: PrismaUnitOfWork) { }

  async handle(): Promise<AppState> {
    const row = await this.uow.db().app_state.findUnique({
      where: { id: 1 },
      include: {
        opened_pdfs: {
          orderBy: [{ ordering: "asc" }, { id: "asc" }],
          include: {
            pdf_document: {
              select: { id: true, name: true, file_path: true },
            },
          },
        },
        library_pdfs: {
          orderBy: [{ ordering: "asc" }, { id: "asc" }],
          include: {
            pdf_document: {
              select: { id: true, name: true, file_path: true },
            },
          },
        },
      },
    });
    if (!row) return EMPTY;
    return {
      id: row.id,
      notes_panel_width: row.notes_panel_width,
      event_log_panel_width: row.event_log_panel_width,
      notes_documents_width: row.notes_documents_width,
      opened_pdfs: row.opened_pdfs.map((entry) => ({
        id: entry.id,
        pdf_document_id: entry.pdf_document_id,
        ordering: entry.ordering,
        is_active: entry.is_active,
        pdf_document: entry.pdf_document,
      })),
      library_pdfs: row.library_pdfs.map((entry) => ({
        id: entry.id,
        pdf_document_id: entry.pdf_document_id,
        ordering: entry.ordering,
        is_active: entry.is_active,
        pdf_document: entry.pdf_document,
      })),
      updated_at: row.updated_at,
    };
  }
}
