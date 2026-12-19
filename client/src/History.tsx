// 历史记录: one interface every creation area jumps to from the same
// bottom-bar button (全屏 used to sit there). The one thing it has to make
// plain is where each work lives: the 临时文件夹, whose contents are
// deleted automatically when their time runs out, or another folder.
// Tapping a work opens it back in its own area — including a 联动前 sketch
// or something deleted into the bin, which is how it is picked back.
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import type { AssetDrawing } from "./AssetManager";

type Storage = ApiResponse<typeof api, "getStorage">;
const TYPES: Record<string, string> = {
  sketch: "涂画", pixel: "像素2D", three: "3D", pixel3d: "像素3D",
  image: "AI图", photo: "照片", liveframe: "实时帧", video: "视频", audio: "音频",
};
const when = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const leftText = (expiresAt: string | null | undefined) => {
  if (!expiresAt) return "不自动删除";
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "已经到期，下次清理会删除";
  const hours = Math.ceil(ms / 3_600_000);
  return hours < 24 ? `还剩 ${hours} 小时自动删除` : `还剩 ${Math.ceil(hours / 24)} 天自动删除`;
};

export function HistoryPanel({ drawings, storage, onOpen, onGoAssets, fromLabel, onBack }: {
  drawings: AssetDrawing[];
  storage: Storage | undefined;
  onOpen: (d: AssetDrawing) => void;
  onGoAssets: () => void;
  /** The canvas area this was opened from; 返回 goes straight back there. */
  fromLabel: string;
  onBack: () => void;
}) {
  const foldersQuery = useQuery({ queryKey: ["folders"], queryFn: () => api.listFolders({}), refetchInterval: 15000 });
  const folders = foldersQuery.data?.folders ?? [];
  const temp = folders.find((f) => f.kind === "temp");
  const folderName = (id: number | null) => id == null ? "未分类" : folders.find((f) => f.id === id)?.name ?? "文件夹";
  const expires = new Map((storage?.items ?? []).map((i) => [i.id, i.expires_at]));
  const inTemp = temp ? drawings.filter((d) => d.folder_id === temp.id) : [];
  const elsewhere = temp ? drawings.filter((d) => d.folder_id !== temp.id) : drawings;

  const row = (d: AssetDrawing, temporary: boolean) => (
    <button
      key={d.id}
      type="button"
      aria-label={`打开 ${d.title}`}
      onClick={() => onOpen(d)}
      className="flex w-full items-center gap-3 rounded-2xl bg-[var(--surface)] p-2.5 text-left"
    >
      {d.imageUrl
        ? <img src={d.imageUrl} alt="" className={`h-14 w-14 shrink-0 rounded-lg bg-white object-cover ${d.trashed_at ? "opacity-50" : ""}`} />
        : <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-[var(--bg)] text-xs font-bold text-[var(--dim)]">{d.mode === "voicepack" ? "音色包" : TYPES[d.asset_type] ?? d.asset_type}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-bold">{d.favorite ? "★ " : ""}{d.title}</span>
        <span className="mt-0.5 block text-xs text-[var(--dim)]">
          {d.mode === "voicepack" ? "音色包" : TYPES[d.asset_type] ?? d.asset_type} · {when(d.updated_at)}
          {d.trashed_at ? " · 已删除，点开找回" : ""}
        </span>
        <span className={`mt-0.5 block text-xs font-semibold ${temporary && expires.get(d.id) ? "text-[#c62f2f] dark:text-[#ff8a8a]" : "text-[var(--dim)]"}`}>
          {temporary
            ? leftText(expires.get(d.id))
            : `${folderName(d.folder_id)} · ${leftText(expires.get(d.id))}`}
        </span>
      </span>
    </button>
  );

  return (
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl px-3 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={`返回${fromLabel}`}
            onClick={onBack}
            className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]"
          >
            ‹ 返回{fromLabel}
          </button>
          <h2 className="min-w-0 flex-1 text-lg font-bold">历史记录</h2>
          <button type="button" onClick={onGoAssets} className="h-10 shrink-0 rounded-xl bg-[var(--surface)] px-3 text-sm font-bold">
            去素材管理整理
          </button>
        </div>
        <p className="mt-1.5 text-sm leading-6 text-[var(--dim)]">
          涂画、像素2D、3D、像素3D底栏右边都是同一个「历史记录」。这里分两堆：
          上面是临时文件夹里的，到期会被自动删除（联动前和初始化前留下的、删进垃圾桶的、随手拍的都在这里，点开就能选回来继续）；
          下面是其他文件夹和未分类的，自己建的文件夹默认永久保存。想把临时的长留，去素材管理把它提到其他文件夹或收藏。
        </p>

        <h3 className="mt-4 text-base font-bold">
          临时文件夹 · 到期自动删除
          <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{inTemp.length} 个{temp && temp.retention_days > 0 ? ` · 保留 ${temp.retention_days} 天` : ""}</span>
        </h3>
        <div className="mt-2 space-y-2">
          {inTemp.length ? inTemp.map((d) => row(d, true))
            : <p className="rounded-2xl bg-[var(--surface)] p-3 text-sm text-[var(--dim)]">临时文件夹现在是空的。</p>}
        </div>

        <h3 className="mt-5 text-base font-bold">
          其他文件夹
          <span className="ml-2 text-sm font-semibold text-[var(--dim)]">{elsewhere.length} 个</span>
        </h3>
        <div className="mt-2 space-y-2 pb-4">
          {elsewhere.length ? elsewhere.map((d) => row(d, false))
            : <p className="rounded-2xl bg-[var(--surface)] p-3 text-sm text-[var(--dim)]">还没有作品在其他文件夹里。在素材管理建个项目文件夹，把想长留的提过去。</p>}
        </div>
      </div>
    </div>
  );
}
