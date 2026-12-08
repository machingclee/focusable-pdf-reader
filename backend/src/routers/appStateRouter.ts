import { createDocRouter } from "../docs/routeRegistry.ts";
import { UpdateAppStateCommand } from "../bounded-contexts/pdf-note-management/command/UpdateAppStateCommand.ts";
import { GetAppStateQuery } from "../bounded-contexts/pdf-note-management/query/GetAppStateQuery.ts";
import { AppStateSchema, UpdateAppStateBodySchema, ErrorResponse } from "../common/schemas.ts";

/**
 * `/app-state` — the one settings row, plus the ordered list of opened PDFs.
 *
 * Each column is one remembered value (`notes_panel_width`, the width of the
 * Notes-of-this-PDF column), and `app_state_opened_pdf` records every open tab
 * left-to-right by `ordering`. A patch writes only the fields it names.
 */
export const appStateRouter = createDocRouter("/app-state");

/** The settings row and its ordered opened PDFs. */
appStateRouter.get(
  "/",
  {
    responseSchema: AppStateSchema,
    summary: "Read the remembered UI state",
    tags: ["app-state"],
  },
  async (req, res) => {
    res.json(await req.queryBus.send(new GetAppStateQuery()));
  },
);

/** Patch one or more fields of the settings row (including opened_pdf_document_ids and library_pdf_document_ids). */
appStateRouter.patch(
  "/",
  {
    bodySchema: UpdateAppStateBodySchema,
    responseSchema: AppStateSchema,
    summary: "Update remembered UI state",
    tags: ["app-state"],
    responses: {
      400: { description: "Invalid body", schema: ErrorResponse },
      404: { description: "No such document in opened_pdf_document_ids or library_pdf_document_ids", schema: ErrorResponse },
    },
  },
  async (req, res) => {
    res.json(await req.commandBus.send(new UpdateAppStateCommand(req.body)));
  },
);
