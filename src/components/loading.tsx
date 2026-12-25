/** In the place of a panel that is still on its way. It can always be closed, and a failed download can be tried again. */
export function Loading({ failed, retry, close }: { failed: boolean; retry: () => void; close: () => void }) {
  return <div role="status">{failed ? <button type="button" onClick={retry} className="min-h-12 underline">Зареди отново</button> : "Зареждам…"}
    <button type="button" onClick={close} className="ml-4 min-h-12 underline">Затвори</button></div>;
}
