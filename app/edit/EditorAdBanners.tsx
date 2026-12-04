'use client';

import Script from 'next/script';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { adsenseApprovedOrigin, adsenseClient, adsenseScriptUrl } from '../lib/adsense';
import styles from './EditorAdBanners.module.css';

export type EditorAdSlots = { top: string; bottom: string };

type AdSenseWindow = Window & { adsbygoogle?: { push: (request: object) => unknown } };

function EditorAdBanner({ position, slot }: { position: keyof EditorAdSlots; slot: string }) {
  const requested = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (requested.current) return;
    requested.current = true;

    try {
      const ads = (window as AdSenseWindow).adsbygoogle ??= [] as object[];
      ads.push({});
    } catch {
      setFailed(true);
    }
  }, []);

  if (failed) return null;

  return (
    <div data-editor-ad={position} className={`${styles.banner} bg-surface-950`}>
      <ins className={`adsbygoogle ${styles.slot}`} data-ad-client={adsenseClient} data-ad-slot={slot} />
    </div>
  );
}

export default function EditorAdBanners({ slots, children }: { slots: EditorAdSlots | null; children: ReactNode }) {
  const [eligibleViewport, setEligibleViewport] = useState(false);
  const [scriptReady, setScriptReady] = useState(false);

  useEffect(() => {
    if (!slots || window.location.origin !== adsenseApprovedOrigin) return;

    const viewport = window.matchMedia('(min-width: 320px) and (min-height: 580px)');
    const enableWhenSpaceAllows = () => {
      if (!viewport.matches) return;
      setEligibleViewport(true);
      viewport.removeEventListener('change', enableWhenSpaceAllows);
    };

    viewport.addEventListener('change', enableWhenSpaceAllows);
    enableWhenSpaceAllows();
    return () => viewport.removeEventListener('change', enableWhenSpaceAllows);
  }, [slots]);

  const showBanners = eligibleViewport && scriptReady && slots;

  return (
    <>
      {eligibleViewport && slots && (
        <Script
          id="adsense-script"
          src={adsenseScriptUrl}
          strategy="afterInteractive"
          crossOrigin="anonymous"
          onReady={() => setScriptReady(true)}
        />
      )}
      {showBanners && <EditorAdBanner position="top" slot={showBanners.top} />}
      {children}
      {showBanners && <EditorAdBanner position="bottom" slot={showBanners.bottom} />}
    </>
  );
}
