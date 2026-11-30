/**
 * The pin writings the notes filter searches — the map, and the elements that
 * finish it.
 *
 * `annotationSearch.ts` decides *which* writing belongs to which card (the pins the
 * note names, and only those); this hook is where the writing comes from. Two
 * sources, because a note can point outside the document it lives in:
 *
 *  - the open document's annotation list (`GET /pdf-documents/:id/annotations`) —
 *    the same queried list the pages draw their pins from, so when the viewer is up
 *    this costs nothing, and the same tags keep it fresh when a pin is retyped;
 *  - one row per pin a note names that this document does not hold. A reference is
 *    cross-document by design, so the list cannot answer those; each is read through
 *    `getAnnotation`, the query a chip in a note resolves with, which makes the
 *    filter and the chip one cache entry rather than two requests.
 *
 * The second source is why the hook hands back `probes` as well as the resolver. A
 * hook cannot start a subscription per id without rendering something that owns it,
 * and a probe is exactly that: it renders nothing, and it stays subscribed for as
 * long as some note names its pin — which is what makes a retyped pin searchable by
 * its new words, with no reload of the list.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { annotationApi } from "../../store/api/annotationApi";
import {
  buildAnnotationTexts,
  mergeAnnotationTexts,
  noteAnnotationTexts,
  referencedAnnotationIds,
} from "../../annotationSearch";
import type { Annotation, Note } from "../../types/dto";

/** What one card can be found by, besides the note and the passage behind it. */
export type AnnotationTextsOf = (strip: Note) => readonly string[];

/**
 * The "nothing yet" answers, as constants.
 *
 * A `= []` or `= new Map()` default would be a fresh identity on every render, which
 * would rebuild the index — and through it the resolver, the filtered list and every
 * card the list draws — on renders that changed nothing.
 */
const NO_ROWS: Annotation[] = [];
const NO_TEXTS: ReadonlyMap<number, string> = new Map();

/**
 * One pin's writing, read for the filter's own sake.
 *
 * It draws nothing: it exists to hold a query a hook cannot start in a loop, and to
 * hand the row's writing up. `null` is the honest answer while the row loads or once
 * it is gone, and the caller must not remember a placeholder — a pin that was
 * deleted would otherwise keep its words in the filter for ever.
 */
function AnnotationTextProbe({
  id,
  onText,
}: {
  id: number;
  onText: (id: number, text: string | null) => void;
}) {
  const { data } = annotationApi.endpoints.getAnnotation.useQuery(id);
  const text = data?.text ?? null;
  useEffect(() => {
    onText(id, text);
  }, [id, text, onText]);
  return null;
}

/**
 * A resolver for what each note's card says besides the note, and the probes that
 * complete it.
 *
 * `notes` is every note of the document the list is reading, folded or not: a
 * reference in a card the filter is currently hiding still names a pin, and asking
 * once for the whole document is what lets the field find a card it had hidden.
 */
export function useAnnotationTexts(
  pdfDocumentId: number,
  notes: readonly Note[],
): { textsOf: AnnotationTextsOf; probes: ReactNode } {
  const { data: rows = NO_ROWS } = annotationApi.endpoints.listDocumentAnnotations.useQuery(
    pdfDocumentId,
  );
  /** This document's pins by id, with the notes' own copies folded in as a fallback. */
  const documentTexts = useMemo(() => buildAnnotationTexts(rows, notes), [rows, notes]);

  /**
   * The pins a note names that this document does not hold.
   *
   * Read from the document's map and never from what the probes have answered: an
   * id that dropped off this list would take its probe's subscription with it, and a
   * pin retyped afterwards would keep its old words in the filter until the list was
   * reloaded.
   */
  const outsideIds = useMemo(
    () => referencedAnnotationIds(notes).filter((id) => !documentTexts.has(id)),
    [notes, documentTexts],
  );

  /** What the probes have answered: id → writing, for the pins read one at a time. */
  const [fetched, setFetched] = useState<ReadonlyMap<number, string>>(NO_TEXTS);
  const remember = useCallback((id: number, text: string | null) => {
    setFetched((current) => {
      const next = text ?? "";
      if ((current.get(id) ?? "") === next) return current;
      const copy = new Map(current);
      // A pin with no writing is nowhere to match, and a pin that is gone must stop
      // matching — so the entry leaves with the writing.
      if (next.length > 0) copy.set(id, next);
      else copy.delete(id);
      return copy;
    });
  }, []);

  const texts = useMemo(
    () => mergeAnnotationTexts(documentTexts, fetched),
    [documentTexts, fetched],
  );
  const textsOf = useCallback((strip: Note) => noteAnnotationTexts(strip, texts), [texts]);

  const probes = useMemo(
    () => (
      <>
        {outsideIds.map((id) => (
          <AnnotationTextProbe key={id} id={id} onText={remember} />
        ))}
      </>
    ),
    [outsideIds, remember],
  );

  return { textsOf, probes };
}
