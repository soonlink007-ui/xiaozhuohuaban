// 多设备：同一 Muse 账号在几台设备上打开小卓画板，内容是云端同一份、
// 各台自动同步；每台自己的标签页和平移缩放视角可以不同。这里是这台
// 设备的身份、自动认的名字，和设置里的「当前操控设备」多选一列表。
// 画板页面拿不到 Muse 语音聊天开在哪台的信号：Sunny 知道语音在哪台时
// 会自己标记（setVoiceChatDevice），这里也有「语音聊天在这台」兜底。
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

export type DeviceControl = ApiResponse<typeof api, "getDeviceControl">;
export type BoardDevice = DeviceControl["devices"][number];

export const AREA_LABELS: Record<string, string> = {
  sketch: "涂画", pixel: "像素2D", pixel3d: "像素3D", three: "3D", ai: "AI图",
  photo: "照片区", video: "视频区", audio: "音频区", live: "实时视频",
  gallery: "素材管理", settings: "设置", help: "帮助",
};

const ID_KEY = "xiaozhuo-board-device-id";
let sessionId = "";

/** This screen's stable id, kept in this browser's local storage. A
 *  cleared browser, or a second browser on one machine, reads as another
 *  screen — which is honest, because it is another window on the board. */
export function boardDeviceId(): string {
  try {
    const kept = localStorage.getItem(ID_KEY);
    if (kept && kept.length >= 8) return kept;
    const made = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(ID_KEY, made);
    return made;
  } catch {
    sessionId ||= `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return sessionId;
  }
}

/** What this screen can honestly say about itself: the family and the
 *  screen size, never the whole user agent. The user can rename it to
 *  红米手机 / Mac mini / iPad Pro in 设置, and that name wins. */
export function inferredDevice(): { inferredName: string; kind: "phone" | "tablet" | "computer" | "unknown"; detail: string } {
  const ua = navigator.userAgent ?? "";
  const touch = navigator.maxTouchPoints ?? 0;
  const w = Math.round(window.screen?.width ?? 0);
  const h = Math.round(window.screen?.height ?? 0);
  const screen = w && h ? `${w}×${h}` : "";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\//.test(ua) ? "Firefox"
    : /CriOS\/|Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "";
  const say = (inferredName: string, kind: "phone" | "tablet" | "computer" | "unknown", system: string) => ({
    inferredName,
    kind,
    detail: [system, browser, screen].filter(Boolean).join(" · ").slice(0, 80),
  });
  if (/iPhone|iPod/i.test(ua)) return say("iPhone", "phone", "iOS");
  // An iPad in desktop mode calls itself a Mac; the touchscreen gives it away.
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1)) return say("iPad", "tablet", "iPadOS");
  if (/Android/i.test(ua)) {
    const model = /Android[^;]*;\s*([^;)]+?)(?:\s+Build|\))/.exec(ua)?.[1]?.trim() ?? "";
    const tablet = Math.min(w, h) >= 600 && !/Mobile/i.test(ua);
    return say(tablet ? "Android 平板" : "Android 手机", tablet ? "tablet" : "phone", model && model.length <= 28 ? `Android ${model}` : "Android");
  }
  if (/Macintosh|Mac OS X/i.test(ua)) return say("Mac 电脑", "computer", "macOS");
  if (/Windows/i.test(ua)) return say("Windows 电脑", "computer", "Windows");
  if (/CrOS/i.test(ua)) return say("Chromebook", "computer", "ChromeOS");
  if (/Linux/i.test(ua)) return say("Linux 电脑", "computer", "Linux");
  return say("这台设备", "unknown", "");
}

function seenLabel(iso: string) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "刚刚还在";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

const SOURCE_LABELS: Record<DeviceControl["control"]["source"], string> = {
  manual: "你手动选的",
  voice: "语音聊天和画板同开这台",
  only_online: "只有这台在线",
  recent: "几台在线、还没认出语音在哪台，先按最近操作的",
  none: "现在没有设备在线",
};

/** Where that screen is looking, in words: its own display area, kept
 *  per device on the server and never copied to another screen. */
function viewLabel(d: BoardDevice): string {
  const v = d.views;
  if (!v) return "";
  if (d.area === "sketch") return `画纸视角 ${Math.round(v.sketch.scale * 100)}%`;
  if (d.area === "pixel") return `像素视角 ${Math.round(v.pixel.scale * 100)}%`;
  if (d.area === "pixel3d" || d.area === "three") {
    const panned = Math.abs(v.camera.tx) > 0.5 || Math.abs(v.camera.tz) > 0.5 || Math.abs(v.camera.ty - 3) > 0.5;
    return `3D 视角距离 ${Math.round(v.camera.distance)}${panned ? " · 已平移" : ""}`;
  }
  return "";
}

function Badge({ children, strong }: { children: string; strong?: boolean }) {
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${
      strong ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--bg)] text-[var(--dim)]"
    }`}>
      {children}
    </span>
  );
}

export function DeviceSettings({
  state,
  thisId,
  onState,
}: {
  state: DeviceControl | null;
  thisId: string;
  onState: (next: DeviceControl) => void;
}) {
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [name, setName] = useState("");
  const mine = state?.devices.find((d) => d.id === thisId) ?? null;
  // The rename box follows the saved name until the user starts typing in it.
  const [nameTouched, setNameTouched] = useState(false);
  useEffect(() => {
    if (!nameTouched) setName(mine?.custom_name ?? "");
  }, [mine?.custom_name, nameTouched]);

  const run = useMutation({
    mutationFn: async (input:
      | { kind: "control"; deviceId: string | null }
      | { kind: "voice"; deviceId: string | null }
      | { kind: "rename"; name: string }) => {
      if (input.kind === "control") return { next: await api.setControlDevice({ deviceId: input.deviceId }), input };
      if (input.kind === "voice") return { next: await api.setVoiceChatDevice({ deviceId: input.deviceId }), input };
      return { next: await api.renameBoardDevice({ deviceId: thisId, name: input.name }), input };
    },
    onSuccess: ({ next, input }) => {
      onState(next);
      setErr("");
      const chosen = next.devices.find((d) => d.id === next.control.device_id);
      setMsg(input.kind === "rename"
        ? "名字存好了，设备列表里就按这个名字认。"
        : input.kind === "voice"
          ? input.deviceId ? "记下了：语音聊天在这台。没手动选时，默认就操控这台。" : "语音聊天的标记清掉了。"
          : input.deviceId
            ? `当前操控：${chosen?.name ?? "选中的那台"}。跟 Sunny 说话时，讨论和新版本都以那台为准。`
            : `回到自动了${chosen ? `，现在操控的是${chosen.name}` : ""}。`);
      if (input.kind === "rename") setNameTouched(false);
    },
    onError: (e) => setErr(e instanceof Error ? e.message : "没弄好，请再试一次。"),
  });

  const control = state?.control;
  const chosen = state?.devices.find((d) => d.id === control?.device_id) ?? null;
  const row = (active: boolean, disabled = false) =>
    `flex w-full items-start gap-2.5 rounded-xl border-2 p-2.5 text-left ${
      active ? "border-[var(--accent)] bg-[var(--bg)]" : "border-[var(--border)] bg-[var(--surface)]"
    } ${disabled ? "opacity-55" : ""}`;

  return (
    <section aria-label="当前操控设备" className="rounded-2xl bg-[var(--surface)] p-3">
      <p className="text-sm font-bold">当前操控设备</p>
      <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
        内容是云端同一份：一台改了，其他台几秒内看到同一内容，各台的标签页和视角可以不同。
        这里多选一选跟 Sunny 说话时操控哪台——手机说话、画板只在电脑或 iPad 上，就选那台。
        列表只列在线的，约一分半没报到自动移出；选中的离线先临时回退。细节在帮助里。
      </p>
      {state && (
        <p role="status" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm font-bold leading-6">
          {chosen
            ? <>现在操控：{chosen.name}{chosen.id === thisId ? "（本机）" : ""} · {control ? SOURCE_LABELS[control.source] : ""}{control?.manual_name && !control.manual_online ? ` · 你选的${control.manual_name}离线，先临时回退，它回来再恢复` : ""}</>
            : "现在没有设备在线，打开一台的画板它就会出现在这里。"}
        </p>
      )}
      {!state ? (
        <p role="status" className="mt-2 text-sm font-semibold text-[var(--dim)]">正在看哪些设备开着画板…</p>
      ) : (
        <div className="mt-2.5 space-y-1.5" role="radiogroup" aria-label="选当前操控设备">
          <button
            type="button"
            role="radio"
            aria-checked={!control?.manual_device_id}
            aria-label="自动选操控设备"
            disabled={run.isPending}
            className={row(!control?.manual_device_id)}
            onClick={() => run.mutate({ kind: "control", deviceId: null })}
          >
            <span aria-hidden="true" className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${!control?.manual_device_id ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
              {!control?.manual_device_id && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold">自动（默认）</span>
              <span className="block text-xs leading-5 text-[var(--dim)]">
                同时打开语音聊天、也打开小卓画板的那台；只有一台在线就是那台。
              </span>
            </span>
          </button>
          {state.devices.map((d) => {
            const active = control?.manual_device_id === d.id;
            const isChosen = control?.device_id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={`操控 ${d.name}${d.id === thisId ? "（本机）" : ""}${d.online ? "" : "，离线不能选"}`}
                disabled={run.isPending || !d.online}
                className={row(active, !d.online)}
                onClick={() => run.mutate({ kind: "control", deviceId: d.id })}
              >
                <span aria-hidden="true" className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${active ? "border-[var(--accent)]" : "border-[var(--border)]"}`}>
                  {active && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-bold">{d.name}</span>
                    <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${d.online ? "bg-[#2e9e5b]" : "bg-[var(--border)]"}`} />
                    <span className="text-xs font-semibold text-[var(--dim)]">{d.online ? "在线" : `离线 · ${seenLabel(d.last_seen_at)}`}</span>
                    {d.id === thisId && <Badge>本机</Badge>}
                    {control?.voice_device_id === d.id && <Badge>语音聊天</Badge>}
                    {isChosen && <Badge strong>当前操控</Badge>}
                  </span>
                  <span className="mt-0.5 block text-xs leading-5 text-[var(--dim)]">
                    {[d.detail, `停在${AREA_LABELS[d.area] ?? d.area}`, d.current_title, viewLabel(d)].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            );
          })}
          {!state.devices.length && (
            <p className="text-sm leading-6 text-[var(--dim)]">还没有设备登记过。这台打开着画板，几秒内就会出现。</p>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={run.isPending || !state}
          className="h-10 rounded-xl bg-[var(--bg)] px-3 text-sm font-bold disabled:opacity-40"
          onClick={() => run.mutate({ kind: "voice", deviceId: control?.voice_device_id === thisId ? null : thisId })}
        >
          {control?.voice_device_id === thisId ? "语音聊天不在这台了" : "语音聊天在这台"}
        </button>
        <span className="min-w-0 flex-1 self-center text-xs leading-5 text-[var(--dim)]">
          画板页面看不到 Muse 的麦克风开在哪台，Sunny 知道时它会自己认；认错或没认时，在正在说话的那台点这个。
        </span>
      </div>
      <label className="mt-3 block text-sm font-semibold text-[var(--dim)]" htmlFor="board-device-name">
        本机名字（几台同类的分不清时起一个，比如红米手机、Mac mini、iPad Pro）
      </label>
      <div className="mt-1 flex gap-1.5">
        <input
          id="board-device-name"
          {...FIELDS.renameBoardDevice.name}
          value={name}
          placeholder={mine?.inferred_name ?? "本机名字"}
          onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
          className="h-10 min-w-0 flex-1 rounded-xl bg-[var(--bg)] px-3 text-sm font-semibold"
        />
        <button
          type="button"
          disabled={run.isPending || !mine}
          className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-40"
          onClick={() => run.mutate({ kind: "rename", name: name.trim() })}
        >
          存名字
        </button>
      </div>
      {msg && <p role="status" className="mt-2 text-sm font-semibold leading-6">{msg}</p>}
      {err && <p role="alert" className="mt-2 text-sm font-semibold leading-6 text-[var(--accent)]">{err}</p>}
    </section>
  );
}
