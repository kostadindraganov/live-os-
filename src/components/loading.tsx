/** In the place of a panel that is still on its way. It can always be closed, and a failed download can be tried again. */
export function Loading({ failed, retry, close, quiet = false }: { failed: boolean; retry: () => void; close: () => void; quiet?: boolean }) {
  return <div role="status" className="sheet flex min-h-48 items-start justify-between gap-3 p-5 leading-[3rem]" data-panel-loading={!failed}>{failed ? <button type="button" onClick={retry} className="min-h-12 underline">Зареди отново</button> : quiet ? <span className="sr-only">Зареждам подробностите.</span> : "Зареждам…"}
    <button type="button" onClick={close} className="ml-4 min-h-12 underline">Затвори</button></div>;
}
