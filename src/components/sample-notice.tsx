/** Belongs next to the data it describes: the map and each channel carry their own. */
export function SampleNotice({ className = "" }: { className?: string }) {
  return (
    <p className={`bg-ink px-5 py-2 text-center font-semibold text-white ${className}`} data-testid="mock-notice">
      Примерни данни. Нищо тук не идва от истинската фабрика.
    </p>
  );
}
