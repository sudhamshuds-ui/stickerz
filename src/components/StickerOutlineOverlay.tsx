import { useEffect, useRef } from 'react';
import { sceneRegistry, type OutlinePayload } from '../three/sceneRegistry';

/**
 * Full-bleed Forage-exact SVG silhouette highlight overlay.
 * Updates DOM path attributes directly from StickerOutlineCapturer with zero React re-renders:
 *  - Soft translucent white interior veil (static 16% on hover, pulsing 8% <-> 26% on selected)
 *  - Subtle warm dark-ink contrast dashed stroke (2.6px, dasharray 5 5)
 *  - Crisp pure white inner dashed stroke (1.6px, dasharray 5 5, marching at 0.9s on selected)
 */
export function StickerOutlineOverlay() {
  const svgRef = useRef<SVGSVGElement>(null);
  const fillRef = useRef<SVGPathElement>(null);
  const shadeRef = useRef<SVGPathElement>(null);
  const dashRef = useRef<SVGPathElement>(null);

  useEffect(() => {
    let lastState = '';
    let lastViewBox = '';
    let lastD = '';

    const apply = (payload: OutlinePayload) => {
      const svg = svgRef.current;
      if (!svg) return;
      if (payload.state !== lastState) {
        svg.setAttribute('data-state', payload.state);
        lastState = payload.state;
      }
      if (payload.viewBox !== lastViewBox) {
        svg.setAttribute('viewBox', payload.viewBox);
        lastViewBox = payload.viewBox;
      }
      if (payload.d !== lastD) {
        if (fillRef.current) fillRef.current.setAttribute('d', payload.d);
        if (shadeRef.current) shadeRef.current.setAttribute('d', payload.d);
        if (dashRef.current) dashRef.current.setAttribute('d', payload.d);
        lastD = payload.d;
      }
    };
    return sceneRegistry.subscribeOutline(apply);
  }, []);

  return (
    <svg
      ref={svgRef}
      className="forage-outline"
      data-state="off"
      preserveAspectRatio="none"
      aria-hidden="true"
      viewBox="0 0 320 200"
    >
      <path ref={fillRef} className="forage-outline-fill" d="" />
      <path ref={shadeRef} className="forage-outline-shade" d="" />
      <path ref={dashRef} className="forage-outline-dash" d="" />
    </svg>
  );
}
