import { useEffect, useMemo, useRef, useState } from 'react';
import type { SharePayload } from '../data/history';
import { useApp } from '../store';
import { Icon, Switch } from '../ui';
import { useModal } from './ticket/SimDrawer';
import { buildShareCopy, renderShareCardCanvas, SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH } from './shareCardCanvas';
import './share.css';

const SocialIcon = {
  X: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.3-8.3L2 3h6.3l4.4 5.8zm-1.1 16.2h1.7L7.4 4.7H5.6z" />
    </svg>
  ),
  Telegram: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M21.2 3.6L2.9 10.7c-1 .4-1 1.6 0 1.9l4.5 1.4 1.7 5.4c.2.7 1.1.9 1.6.4l2.6-2.4 4.7 3.4c.6.4 1.4.1 1.6-.6l3.2-15.1c.2-1-.7-1.8-1.6-1.5zM9.5 14.2l8.4-7.4-6.7 8.6-.3 3.1z" />
    </svg>
  ),
  Discord: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M19.6 5.3A16.6 16.6 0 0 0 15.5 4l-.5 1a15.4 15.4 0 0 0-6 0l-.5-1a16.6 16.6 0 0 0-4.1 1.3C1.8 9.2 1.1 13 1.4 16.8a16.7 16.7 0 0 0 5 2.5l1.1-1.7c-.6-.2-1.2-.5-1.7-.8l.4-.3a11.9 11.9 0 0 0 11.6 0l.4.3c-.5.3-1.1.6-1.7.8l1.1 1.7a16.6 16.6 0 0 0 5-2.5c.4-4.4-.7-8.2-3-11.5zM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z" />
    </svg>
  ),
  Blink: () => (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 5.5h14l-3 3H4zM4 10.5h14l3 3H7zM7 15.5h14l-3 3H4z" />
    </svg>
  ),
};

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy.
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    el.remove();
    return ok;
  } catch {
    return false;
  }
}

export function ShareModal({ payload, onClose }: { payload: SharePayload | null; onClose: () => void }) {
  const { prefs, showToast } = useApp();
  const dialogRef = useModal(!!payload);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hideSize, setHideSize] = useState(prefs.hideSizeDefault);
  const [thumbUrl, setThumbUrl] = useState<string>('');
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [statusBlock, setStatusBlock] = useState<{ title: string; body: string; pre?: string } | null>(null);

  // Re-initialize privacy toggle & clear previous feedback whenever a fresh trade is opened.
  useEffect(() => {
    if (!payload) return;
    setHideSize(prefs.hideSizeDefault);
    setLastAction(null);
    setStatusBlock(null);
  }, [payload, prefs.hideSizeDefault]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://galahad.app';
  const copy = useMemo(() => (payload ? buildShareCopy(payload, hideSize, origin) : null), [payload, hideSize, origin]);

  // Paint the live 1200×630 canvas whenever payload or Hide $ size changes.
  useEffect(() => {
    if (!payload || !canvasRef.current) return;
    let cancelled = false;
    void renderShareCardCanvas(canvasRef.current, payload, hideSize, 1).then((rendered) => {
      if (cancelled) return;
      try {
        setThumbUrl(rendered.toDataURL('image/png'));
      } catch {
        setThumbUrl('');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [payload, hideSize]);

  const handleTogglePrivacy = (next: boolean) => {
    setHideSize(next);
    setStatusBlock({
      title: next ? 'Dollar sizes hidden.' : 'Dollar sizes shown.',
      body: next
        ? 'The card preview, X post, Discord copy, and 1200×630 PNG now show only %, ¢, multiplier, and margin of safety.'
        : 'Stake and payoff amounts are shown in dollars; your wallet balance is never included.',
    });
  };

  const handleShareX = async () => {
    if (!copy) return;
    const fullPost = `${copy.xText} ${copy.blinkUrl}`;
    await copyText(fullPost);
    try {
      window.open(copy.xIntentUrl, '_blank', 'noopener,noreferrer');
    } catch {
      // Popup blocker fallback: clipboard already has the full post.
    }
    setLastAction('x');
    setStatusBlock({
      title: `X post ready${hideSize ? ' (dollars hidden)' : ''}.`,
      body: fullPost,
    });
    showToast('Opened X composer · post copied');
  };

  const handleShareTelegram = async () => {
    if (!copy) return;
    const fullPost = `${copy.xText} ${copy.blinkUrl}`;
    await copyText(fullPost);
    try {
      window.open(copy.telegramUrl, '_blank', 'noopener,noreferrer');
    } catch {
      // Popup blocker fallback: clipboard already has the message.
    }
    setLastAction('tg');
    setStatusBlock({
      title: 'Telegram share ready.',
      body: fullPost,
    });
    showToast('Opened Telegram share');
  };

  const handleCopyDiscord = async () => {
    if (!copy) return;
    await copyText(copy.discordSnippet);
    setLastAction('dc');
    setStatusBlock({
      title: `Copied Discord slip${hideSize ? ' (dollars hidden)' : ''}:`,
      body: '',
      pre: copy.discordSnippet,
    });
    showToast('Copied Discord slip');
  };

  const handleSavePng = async () => {
    if (!payload || !copy) return;
    const exportCanvas = document.createElement('canvas');
    await renderShareCardCanvas(exportCanvas, payload, hideSize, 1);
    const filename = copy.pngFilename;
    const triggerDownload = (href: string, revoke: boolean) => {
      const a = document.createElement('a');
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (revoke) window.setTimeout(() => URL.revokeObjectURL(href), 4000);
    };

    if (exportCanvas.toBlob) {
      exportCanvas.toBlob((blob) => {
        if (blob) {
          triggerDownload(URL.createObjectURL(blob), true);
        } else {
          triggerDownload(exportCanvas.toDataURL('image/png'), false);
        }
      }, 'image/png');
    } else {
      triggerDownload(exportCanvas.toDataURL('image/png'), false);
    }

    setLastAction('png');
    setStatusBlock({
      title: `Saved ${filename} · 1200×630 PNG`,
      body: hideSize ? 'Dollar sizes hidden — rendered locally in your browser.' : 'Rendered locally in your browser.',
    });
    showToast('Saved 1200×630 PNG');
  };

  const handleCopyBlink = async () => {
    if (!copy) return;
    await copyText(copy.blinkUrl);
    setLastAction('blink');
    setStatusBlock({
      title: 'Copied share link.',
      body: copy.blinkUrl,
    });
    showToast('Copied share link');
  };

  const handleCopyChallenge = async () => {
    if (!copy) return;
    const txt = `${copy.challengeText} ${copy.fadeUrl}`;
    await copyText(txt);
    setStatusBlock({
      title: `${copy.challengeTitle} copied.`,
      body: txt,
    });
    showToast(`Copied ${copy.challengeTitle.toLowerCase()}`);
  };

  const handleBlinkPreviewClick = async (url: string, label: string) => {
    await copyText(url);
    showToast(`Copied ${label} link`);
  };

  const safeHandle = payload?.handle?.trim() || 'Guest';
  const initial = safeHandle.replace(/^@/, '').slice(0, 1).toUpperCase();
  const isNo = payload?.side === 'NO';
  const isPredict = payload?.kind === 'predict';

  return (
    <dialog
      ref={dialogRef}
      className="modal share-modal"
      data-component="share-modal"
      onClose={onClose}
      onClick={(e) => e.target === dialogRef.current && onClose()}
      aria-labelledby="share-modal-title"
    >
      {payload && copy && (
        <>
          <div className="share-head">
            <div className="share-head-title">
              <h2 id="share-modal-title">{payload.kind === 'shield' ? 'Share shield receipt' : 'Share your trade'}</h2>
              {payload.isSample && <span className="share-sample-pill">Sample card</span>}
            </div>
            <div className="share-privacy-pill">
              <Switch on={hideSize} onChange={handleTogglePrivacy} signal>
                <span>Hide $ size</span>
              </Switch>
            </div>
            <button type="button" className="icon-btn share-close-btn" data-size="sm" aria-label="Close" onClick={onClose}>
              <Icon.Close />
            </button>
          </div>

          <div className="share-layout">
            <div className="share-primary-col">
              <div className="share-canvas-frame">
                <canvas
                  ref={canvasRef}
                  className="share-canvas"
                  width={SHARE_CARD_WIDTH}
                  height={SHARE_CARD_HEIGHT}
                  role="img"
                  aria-label={`Share card preview: ${copy.altText}`}
                />
              </div>

              <div className="share-challenge">
                <div className="share-challenge-txt">
                  <b>{copy.challengeTitle}</b>
                  <span>{copy.challengeText}</span>
                </div>
                <button type="button" className="btn" data-size="sm" onClick={() => void handleCopyChallenge()}>
                  <Icon.Copy />
                  Copy
                </button>
              </div>

              <div className="share-actions" role="group" aria-label="Share actions">
                <button
                  type="button"
                  className="share-act-btn"
                  data-variant="primary"
                  data-done={lastAction === 'x' || undefined}
                  onClick={() => void handleShareX()}
                >
                  <SocialIcon.X />
                  <span>Share on X</span>
                </button>
                <button
                  type="button"
                  className="share-act-btn"
                  data-done={lastAction === 'tg' || undefined}
                  onClick={() => void handleShareTelegram()}
                >
                  <SocialIcon.Telegram />
                  <span>Telegram</span>
                </button>
                <button
                  type="button"
                  className="share-act-btn"
                  aria-label="Copy for Discord"
                  data-done={lastAction === 'dc' || undefined}
                  onClick={() => void handleCopyDiscord()}
                >
                  <SocialIcon.Discord />
                  <span>Discord</span>
                </button>
                <button
                  type="button"
                  className="share-act-btn"
                  data-done={lastAction === 'png' || undefined}
                  onClick={() => void handleSavePng()}
                >
                  <Icon.Download />
                  <span>Save PNG</span>
                </button>
                <button
                  type="button"
                  className="share-act-btn"
                  data-done={lastAction === 'blink' || undefined}
                  onClick={() => void handleCopyBlink()}
                >
                  <SocialIcon.Blink />
                  <span>Copy link</span>
                </button>
              </div>

              {statusBlock && (
                <div className="share-status" aria-live="polite">
                  <b>{statusBlock.title}</b>
                  {statusBlock.body && <> {statusBlock.body}</>}
                  {statusBlock.pre && <pre>{statusBlock.pre}</pre>}
                </div>
              )}
            </div>

            <aside className="share-feed-col" aria-label="Preview on X">
              <span className="share-feed-label">Preview on X</span>
              <div className="share-feed-card">
                <div className="share-feed-head">
                  <span className="share-feed-av" aria-hidden="true">
                    {initial}
                  </span>
                  <div className="share-feed-who">
                    <b>{safeHandle}</b>
                    <span className="micro faint">Shared from Galahad · just now</span>
                  </div>
                  <span className="share-feed-tier">{payload.tierLabel}</span>
                </div>
                <p className="share-feed-text">
                  {copy.xText} <span className="faint">galahad.app</span>
                </p>
                {thumbUrl && (
                  <img
                    className="share-feed-thumb"
                    src={thumbUrl}
                    alt={`Card preview: ${copy.altText}`}
                    width={SHARE_CARD_WIDTH}
                    height={SHARE_CARD_HEIGHT}
                  />
                )}
                <div className="share-blink-btns">
                  <button
                    type="button"
                    className="share-blink-btn"
                    data-tone={isPredict ? (isNo ? 'no' : 'yes') : 'yes'}
                    onClick={() => void handleBlinkPreviewClick(copy.agreeUrl, copy.agreeLabel)}
                  >
                    {copy.agreeLabel}
                  </button>
                  <button
                    type="button"
                    className="share-blink-btn"
                    data-tone={isPredict ? (isNo ? 'yes' : 'no') : 'neutral'}
                    onClick={() => void handleBlinkPreviewClick(copy.fadeUrl, copy.fadeLabel)}
                  >
                    {copy.fadeLabel}
                  </button>
                </div>
                <p className="micro faint">
                  In supported wallets this shows as a one-tap button. Elsewhere it shows as an image card.
                </p>
              </div>
            </aside>
          </div>
        </>
      )}
    </dialog>
  );
}
