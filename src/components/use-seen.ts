import { useEffect, useRef, useState } from "react";

/** true from the first time it is on the screen. What stands below the fold asks for nothing until then. */
export function useSeen<T extends Element>(at = false) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(at);
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) setSeen(true); });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return { ref, seen };
}
