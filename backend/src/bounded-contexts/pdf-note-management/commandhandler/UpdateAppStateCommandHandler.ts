import {
  CommandHandler,
  type CommandContext,
  type ICommandHandler,
} from "@machingclee/express-cqrs";
import { ErrorFactory } from "../../../common/http.ts";
import { PrismaUnitOfWork } from "../../../infrastructure/prisma/unitOfWork.ts";
import { UpdateAppStateCommand } from "../command/UpdateAppStateCommand.ts";
import { AppStateUpdatedEvent } from "../event/AppStateUpdatedEvent.ts";
import type { AppState, AppStateOpenedPdf } from "../types.ts";

/** The only settings row. The check constraint refuses any other id. */
const APP_STATE_ID = 1;

type TabTable = "app_state_opened_pdf" | "app_state_library_pdf";

/** Patch the singleton settings row, creating it the first time. */
@CommandHandler(UpdateAppStateCommand, {
  inject: [PrismaUnitOfWork],
  emits: [AppStateUpdatedEvent],
})
export class UpdateAppStateCommandHandler implements ICommandHandler<UpdateAppStateCommand, AppState> {
  constructor(private readonly uow: PrismaUnitOfWork) { }

  private async validateTabUpdate(
    table: TabTable,
    ids: number[] | undefined,
    activeId: number | null | undefined,
    idsField: string,
    listName: string,
  ): Promise<number[] | undefined> {
    const db = this.uow.db();
    if (ids !== undefined) {
      const uniqueIds = Array.from(new Set(ids));
      if (uniqueIds.length > 0) {
        const existing = await db.pdf_document.findMany({
          where: { id: { in: uniqueIds } },
          select: { id: true },
        });
        const found = new Set(existing.map((document) => document.id));
        const missing = uniqueIds.find((id) => !found.has(id));
        if (missing !== undefined) {
          throw ErrorFactory.ofNotFound(`PDF document ${missing} does not exist`);
        }
      }
      if (activeId != null && !uniqueIds.includes(activeId)) {
        throw ErrorFactory.ofBadRequest(
          `Active PDF document ${activeId} must be in ${idsField}`,
        );
      }
      return uniqueIds;
    }

    if (activeId != null) {
      const existingDoc = await db.pdf_document.findUnique({
        where: { id: activeId },
        select: { id: true },
      });
      if (!existingDoc) {
        throw ErrorFactory.ofNotFound(`PDF document ${activeId} does not exist`);
      }
      const existingTab =
        table === "app_state_opened_pdf"
          ? await db.app_state_opened_pdf.findFirst({
              where: { app_state_id: APP_STATE_ID, pdf_document_id: activeId },
              select: { id: true },
            })
          : await db.app_state_library_pdf.findFirst({
              where: { app_state_id: APP_STATE_ID, pdf_document_id: activeId },
              select: { id: true },
            });
      if (!existingTab) {
        throw ErrorFactory.ofBadRequest(
          `PDF document ${activeId} is not currently in ${listName}`,
        );
      }
    }
    return undefined;
  }

  private async applyTabUpdate(
    table: TabTable,
    uniqueIds: number[] | undefined,
    activeId: number | null | undefined,
  ): Promise<void> {
    const db = this.uow.db();
    if (table === "app_state_opened_pdf") {
      if (uniqueIds !== undefined) {
        let resolvedActiveId: number | null;
        if (activeId !== undefined) {
          resolvedActiveId = activeId;
        } else {
          const previousActive = await db.app_state_opened_pdf.findFirst({
            where: { app_state_id: APP_STATE_ID, is_active: true },
            select: { pdf_document_id: true },
          });
          resolvedActiveId =
            previousActive && uniqueIds.includes(previousActive.pdf_document_id)
              ? previousActive.pdf_document_id
              : (uniqueIds[0] ?? null);
        }

        await db.app_state_opened_pdf.deleteMany({
          where: { app_state_id: APP_STATE_ID },
        });
        for (let ordering = 0; ordering < uniqueIds.length; ordering += 1) {
          const documentId = uniqueIds[ordering]!;
          await db.app_state_opened_pdf.create({
            data: {
              app_state_id: APP_STATE_ID,
              pdf_document_id: documentId,
              ordering,
              is_active: documentId === resolvedActiveId,
            },
          });
        }
      } else if (activeId !== undefined) {
        await db.app_state_opened_pdf.updateMany({
          where: { app_state_id: APP_STATE_ID },
          data: { is_active: false },
        });
        if (activeId !== null) {
          await db.app_state_opened_pdf.updateMany({
            where: { app_state_id: APP_STATE_ID, pdf_document_id: activeId },
            data: { is_active: true },
          });
        }
      }
      return;
    }

    if (uniqueIds !== undefined) {
      let resolvedActiveId: number | null;
      if (activeId !== undefined) {
        resolvedActiveId = activeId;
      } else {
        const previousActive = await db.app_state_library_pdf.findFirst({
          where: { app_state_id: APP_STATE_ID, is_active: true },
          select: { pdf_document_id: true },
        });
        resolvedActiveId =
          previousActive && uniqueIds.includes(previousActive.pdf_document_id)
            ? previousActive.pdf_document_id
            : (uniqueIds[0] ?? null);
      }

      await db.app_state_library_pdf.deleteMany({
        where: { app_state_id: APP_STATE_ID },
      });
      for (let ordering = 0; ordering < uniqueIds.length; ordering += 1) {
        const documentId = uniqueIds[ordering]!;
        await db.app_state_library_pdf.create({
          data: {
            app_state_id: APP_STATE_ID,
            pdf_document_id: documentId,
            ordering,
            is_active: documentId === resolvedActiveId,
          },
        });
      }
    } else if (activeId !== undefined) {
      await db.app_state_library_pdf.updateMany({
        where: { app_state_id: APP_STATE_ID },
        data: { is_active: false },
      });
      if (activeId !== null) {
        await db.app_state_library_pdf.updateMany({
          where: { app_state_id: APP_STATE_ID, pdf_document_id: activeId },
          data: { is_active: true },
        });
      }
    }
  }

  private async readTabList(table: TabTable): Promise<AppStateOpenedPdf[]> {
    const db = this.uow.db();
    const rows =
      table === "app_state_opened_pdf"
        ? await db.app_state_opened_pdf.findMany({
            where: { app_state_id: APP_STATE_ID },
            orderBy: [{ ordering: "asc" }, { id: "asc" }],
            include: {
              pdf_document: { select: { id: true, name: true, file_path: true } },
            },
          })
        : await db.app_state_library_pdf.findMany({
            where: { app_state_id: APP_STATE_ID },
            orderBy: [{ ordering: "asc" }, { id: "asc" }],
            include: {
              pdf_document: { select: { id: true, name: true, file_path: true } },
            },
          });
    return rows.map((entry) => ({
      id: entry.id,
      pdf_document_id: entry.pdf_document_id,
      ordering: entry.ordering,
      is_active: entry.is_active,
      pdf_document: entry.pdf_document,
    }));
  }

  async handle(command: UpdateAppStateCommand, context: CommandContext): Promise<AppState> {
    const {
      notes_panel_width,
      event_log_panel_width,
      notes_documents_width,
      opened_pdf_document_ids,
      active_opened_pdf_document_id,
      library_pdf_document_ids,
      active_library_pdf_document_id,
    } = command.input;
    if (
      notes_panel_width === undefined &&
      event_log_panel_width === undefined &&
      notes_documents_width === undefined &&
      opened_pdf_document_ids === undefined &&
      active_opened_pdf_document_id === undefined &&
      library_pdf_document_ids === undefined &&
      active_library_pdf_document_id === undefined
    ) {
      throw ErrorFactory.ofBadRequest("Update app state needs at least one field");
    }

    const uniqueOpenedIds = await this.validateTabUpdate(
      "app_state_opened_pdf",
      opened_pdf_document_ids,
      active_opened_pdf_document_id,
      "opened_pdf_document_ids",
      "opened_pdfs",
    );
    const uniqueLibraryIds = await this.validateTabUpdate(
      "app_state_library_pdf",
      library_pdf_document_ids,
      active_library_pdf_document_id,
      "library_pdf_document_ids",
      "library_pdfs",
    );

    const db = this.uow.db();
    const now = Date.now();
    const row = await db.app_state.upsert({
      where: { id: APP_STATE_ID },
      create: {
        id: APP_STATE_ID,
        notes_panel_width: notes_panel_width ?? null,
        event_log_panel_width: event_log_panel_width ?? null,
        notes_documents_width: notes_documents_width ?? null,
        updated_at: now,
      },
      update: {
        ...(notes_panel_width === undefined ? {} : { notes_panel_width }),
        ...(event_log_panel_width === undefined ? {} : { event_log_panel_width }),
        ...(notes_documents_width === undefined ? {} : { notes_documents_width }),
        updated_at: now,
      },
    });

    await this.applyTabUpdate("app_state_opened_pdf", uniqueOpenedIds, active_opened_pdf_document_id);
    await this.applyTabUpdate("app_state_library_pdf", uniqueLibraryIds, active_library_pdf_document_id);

    const openedPdfs = await this.readTabList("app_state_opened_pdf");
    const libraryPdfs = await this.readTabList("app_state_library_pdf");
    const activeOpenedId = openedPdfs.find((entry) => entry.is_active)?.pdf_document_id ?? null;
    const activeLibraryId = libraryPdfs.find((entry) => entry.is_active)?.pdf_document_id ?? null;

    context.events.add(
      new AppStateUpdatedEvent(
        row.notes_panel_width,
        row.event_log_panel_width,
        row.notes_documents_width,
        openedPdfs.map((entry) => entry.pdf_document_id),
        activeOpenedId,
        libraryPdfs.map((entry) => entry.pdf_document_id),
        activeLibraryId,
      ),
    );
    return {
      id: row.id,
      notes_panel_width: row.notes_panel_width,
      event_log_panel_width: row.event_log_panel_width,
      notes_documents_width: row.notes_documents_width,
      opened_pdfs: openedPdfs,
      library_pdfs: libraryPdfs,
      updated_at: row.updated_at,
    };
  }
}
