import { baseApi } from "./baseApi";
import type { AppState, UpdateAppStateInput } from "../../types/dto";

/**
 * `/app-state` is one settings row plus the ordered list of opened PDF tabs
 * (`app_state_opened_pdf`). A patch names only the fields it changes, and
 * invalidates the row so a later read sees them.
 */
export const appStateApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getAppState: builder.query<AppState, void>({
      query: () => "/app-state",
      providesTags: [{ type: "AppState", id: "MAP" }],
    }),

    updateAppState: builder.mutation<AppState, UpdateAppStateInput>({
      query: (body) => ({
        url: "/app-state",
        method: "PATCH",
        body,
      }),
      invalidatesTags: [{ type: "AppState", id: "MAP" }],
    }),
  }),
});
