import { useState } from "react";

/** How long deleted work waits in the 临时文件夹 bin, in the folder's
 *  own actual days (7 unless the user changed it). */
export function trashDaysText(days: number): string {
  return days > 0
    ? `${days} 天内没找回、没提到其他文件夹，才自动删除`
    : "临时文件夹现在不自动删除，随时能找回";
}

/** 随手删除键：就放在内容旁边，不用去素材管理找。点一下先变成
 *  「确认删除 / 取消」，防手指误碰；确认了是删进临时文件夹这个
 *  垃圾桶，不是销毁，期限内能从素材管理找回。
 *  onDelete 自己处理成功/失败提示，这里只管两步确认和忙碌状态。 */
export function DeleteButton({ label, confirmLabel = "确认删除，进垃圾桶", onDelete, className = "", ariaLabel }: {
  label: string; confirmLabel?: string; onDelete: () => Promise<void>; className?: string; ariaLabel?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!confirming) {
    return (
      <button type="button" aria-label={ariaLabel} onClick={() => setConfirming(true)}
        className={`shrink-0 rounded-lg border border-[#c62f2f] bg-[var(--surface)] px-3 py-2 text-sm font-bold text-[#c62f2f] dark:border-[#ff8a8a] dark:text-[#ff8a8a] ${className}`}>
        {label}
      </button>
    );
  }
  return (
    <span className={`flex shrink-0 flex-wrap gap-1.5 ${className}`}>
      <button type="button" disabled={busy} aria-label={`确认${ariaLabel ?? label}`}
        className="rounded-lg bg-[#c62f2f] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
        onClick={() => void (async () => {
          setBusy(true);
          try { await onDelete(); } finally { setBusy(false); setConfirming(false); }
        })()}>
        {busy ? "正在删…" : confirmLabel}
      </button>
      <button type="button" disabled={busy} aria-label={`取消${ariaLabel ?? label}`}
        className="rounded-lg bg-[var(--bg)] px-3 py-2 text-sm font-bold text-[var(--text)] disabled:opacity-40"
        onClick={() => setConfirming(false)}>
        取消
      </button>
    </span>
  );
}
