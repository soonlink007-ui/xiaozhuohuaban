import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
BOARD,
MAX_PIXEL_SIZE,
MAX_SKETCH_H,
MAX_SKETCH_LAYERS,
MAX_SKETCH_W,
PIXEL_EXPAND,
SKETCH_EXPAND,
activeFrame,
activeLayer,
blankCells,
canvasToPngBase64,
clonePixel,
currentSketchLayer,
emptyPixel,
emptySketch,
expandPixel,
expandSketch,
floodFill,
newSketchLayer,
normalizePixelDoc,
normalizeSketchDoc,
paintPixel,
paintSketch,
pixelCellsCanvas,
pixelExportCanvas,
resizePixel,
sketchExportCanvas,
sketchIsEmpty,
sketchLayerCanvas,
sketchLayerEmpty,
syncPixel,
syncSketch,
uid,
withActiveCells,
type PixelDoc,
type PixelView,
type Pt,
type Shape,
type SketchDoc,
type SketchLayer,
} from "./drawing";
import { LayerButton, LayerPanel } from "./Layers";
import { gifBlob, makeExport, type ExportFormat } from "./exporters";
import {
ditherFill,
lineCells,
mirrorCells,
pixelPerfectCells,
replaceColor,
type Cell,
type DitherPattern,
type Symmetry,
} from "./pixelTools";
import { PixelToolsSheet } from "./PixelToolsSheet";
import type { BlockChoice, BoardCamera, ThreeSelection, ThreeTool } from "./ThreeBoard";
import { DeviceSettings, boardDeviceId, inferredDevice, type DeviceControl } from "./Devices";
import { parseStl, smoothVoxels, voxelizeImage, voxelizeMesh } from "./meshTools";
import { blockThumb } from "./voxelBlocks";
import { EARPHONE_NAME } from "./earphoneModel";
// PhotoBoard itself is lazy below; its decode helpers are imported on
// demand inside importSketchImage so 照片区 code stays out of first paint.
import { AiLinkPanel } from "./AiLink";
import { HistoryPanel } from "./History";
import { grabLayerRegion, pointInRegion, recolourRegion, rectRegion, regionBounds, type SketchSelection } from "./sketchSelection";
import { ColorButton } from "./ColorWheel";
import {
BLOCKS,
FLOOR_EXPAND,
HEIGHT_EXPAND,
MAX_SPACE,
MAX_VOXELS,
emptyThree,
glbBlob,
normalizeThreeDoc,
objBlob,
pixelToVoxels,
placedModelMesh,
sceneSize,
shownView,
stlBlob,
threeBounds,
threePrecisionSteps,
threemfBlob,
type SceneModel,
type SceneObject,
type ThreeDoc,
} from "./threeScene";

const FIELDS = actionFields<typeof Actions>();
setFailureNoticeText(() => "没弄好，请再试一次。");

// Heavy zones load on first open, not at first paint: 3D pulls in three.js,
// 音频区 pulls in wavesurfer, and 素材管理/帮助/照片区/实时视频 are each a
// large panel the opening 涂画 screen never shows. Keeping their module
// code (and those libraries) out of the startup path is what lets the tab
// bar and canvas appear quickly on a phone, especially the first open
// after an update when nothing is cached. Each zone still unmounts when
// you leave it, exactly as before; only its first open waits a beat,
// covered by the 正在打开这个区 fallback at each use site.
const ThreeBoard = lazy(() => import("./ThreeBoard").then((m) => ({ default: m.ThreeBoard })));
const PhotoBoard = lazy(() => import("./PhotoBoard").then((m) => ({ default: m.PhotoBoard })));
const AudioBoard = lazy(() => import("./AudioBoard").then((m) => ({ default: m.AudioBoard })));
const LiveVideo = lazy(() => import("./LiveVideo").then((m) => ({ default: m.LiveVideo })));
const HelpPanel = lazy(() => import("./Help").then((m) => ({ default: m.HelpPanel })));
const AssetManager = lazy(() => import("./AssetManager").then((m) => ({ default: m.AssetManager })));
const zoneLoading = (
  <div className="flex h-full min-h-40 items-center justify-center px-4 py-10" role="status">
    <p className="text-sm font-semibold text-[var(--dim)]">正在打开这个区…</p>
  </div>
);

type Mode = "sketch" | "pixel" | "three";
type SketchTool = "pen" | "line" | "rect" | "ellipse" | "curve" | "arrow" | "text" | "eraser" | "select" | "move";
type PixelTool = "pen" | "line" | "fill" | "picker" | "eraser" | "move" | "dither" | "replace";
type Summary = ApiResponse<typeof api, "listDrawings">["drawings"][number];
type FullDrawing = NonNullable<ApiResponse<typeof api, "getDrawing">["drawing"]>;
type AiState = ApiResponse<typeof api, "getAiState">;
type AiImage = NonNullable<AiState["current"]>;
/** One AI图 → 涂画 transfer. The linkage is one-way because strokes
 *  cannot travel back into a prompt; manual buttons and the switch use
 *  exactly the same road: no popup, only the chosen layer changes,
 *  just its old content goes to the 临时文件夹, every other layer
 *  (底图 included) stays in the original work. */
type AiSketchTransfer = {
  image: AiImage;
  mode: "draw" | "trace";
  goToSketch: boolean;
  source: "manual" | "link";
  // Undefined uses the saved AI layer setting; null is 底图.
  layerId?: string | null;
};
type PhotoLinkResult = ApiResponse<typeof api, "putPhotoOnSketch">["link"];
type Meta = { id: number | null; title: string };
/** Undo/redo stacks as the server keeps them: whole document JSON per step. */
type SavedHistory = { past: string[]; future: string[] };
type SunnyResult = { sourceId: number | null; polishedId: number; note: string | null; showing: "sunny" | "original" };
type SaveState = { state: "idle" | "saving" | "saved" | "error"; at?: string };
type AiStyle = "pixel" | "product" | "three" | "illustration";
type AiSize = "square" | "portrait" | "landscape";
type AnyFormat = ExportFormat | "stl" | "obj" | "glb" | "3mf";
type VideoSourceKind = Mode | "ai" | "drawing";
type VideoSource = { kind: VideoSourceKind; id: number | null };

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const WIDTHS = [
  { v: 4, label: "细" }, { v: 8, label: "中" }, { v: 14, label: "粗" }, { v: 24, label: "特粗" },
];

const ICONS: Record<string, ReactNode> = {
  pen: <path d="M4 20l1.2-4.2L16.5 4.5a2.12 2.12 0 0 1 3 3L8.2 18.8 4 20z" />,
  line: (<><path d="M6 18L18 6" /><circle cx="5" cy="19" r="1.6" /><circle cx="19" cy="5" r="1.6" /></>),
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  curve: <path d="M3 19C7 7 17 7 21 19" />,
  arrow: <path d="M4 20L19 5M10.5 5H19v8.5" />,
  text: <path d="M5 5h14M12 5v14M9 19h6" />,
  eraser: <path d="M7 20h13M5.5 15.5L14 4l6 6-7.5 10H8l-2.5-4.5z" />,
  pixel: (<><rect x="4" y="4" width="7" height="7" /><rect x="13" y="13" width="7" height="7" /><path d="M13 4h7v7M4 13v7h7" /></>),
  fill: <path d="M5 11l6.5-6.5L18 11l-6.5 6.5H8L5 11zM19 16c1.2 1.6 2 2.7 2 3.7A2 2 0 0 1 17 19.7c0-1 .8-2.1 2-3.7z" />,
  picker: <path d="M14.5 3.5l6 6-9.5 9.5H5v-6l9.5-9.5zM12 6l6 6" />,
  move: <path d="M12 3v18M3 12h18M12 3L9 6m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3m-3 3 3 3M21 12l-3-3m3 3-3 3" />,
  tools: <path d="M4 8h16v12H4zM9 8V5h6v3M4 13h16M10 13v2h4v-2" />,
  rotate: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 3v4h-4" />,
  cube: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9" />,
  moveBlock: (<><path d="M12 8l5 2.8v5.4L12 19l-5-2.8v-5.4L12 8zM7 10.8l5 2.8 5-2.8M12 13.6V19" /><path d="M12 2.5V7M9.5 5L12 2.5 14.5 5M2.5 12H6M5 9.5L2.5 12 5 14.5M21.5 12H18M19 9.5L21.5 12 19 14.5" /></>),
  object: (<><circle cx="8" cy="15" r="5" /><path d="M14 4h6v7h-6z" /></>),
  select: (<><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" strokeDasharray="3 2.4" /><path d="M9 15l6-6M11 9h4v4" /></>),
};

function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

const SKETCH_TOOLS: { id: SketchTool; label: string; icon: string; hint: string }[] = [
  { id: "pen", label: "画笔", icon: "pen", hint: "手指在纸上划，随便涂，画完自动保存" },
  { id: "line", label: "直线", icon: "line", hint: "按住拖一条直线" },
  { id: "rect", label: "矩形", icon: "rect", hint: "按住拖出矩形" },
  { id: "ellipse", label: "圆", icon: "ellipse", hint: "按住拖出圆或椭圆" },
  { id: "curve", label: "曲线", icon: "curve", hint: "" },
  { id: "arrow", label: "箭头", icon: "arrow", hint: "按住拖一个箭头，指给 Sunny 看" },
  { id: "text", label: "文字", icon: "text", hint: "点一下要写字的地方" },
  { id: "eraser", label: "橡皮", icon: "eraser", hint: "划过哪里擦哪里" },
  { id: "select", label: "抓取", icon: "select", hint: "框选或套索当前层，选好再抓成图层、移动、删除或换色" },
  { id: "move", label: "移动", icon: "move", hint: "按住拖动画纸，把屏幕外的内容拖回来看；双指也能缩放平移，这只是本机视角" },
];
const PIXEL_TOOLS: { id: PixelTool; label: string; icon: string; hint: string }[] = [
  { id: "pen", label: "画笔", icon: "pixel", hint: "点格子上色，按住划可以连着画" },
  { id: "line", label: "直线", icon: "line", hint: "按住拖像素直线，不出多余拐点" },
  { id: "fill", label: "填充", icon: "fill", hint: "点一块地方，整块填上颜色" },
  { id: "picker", label: "取色", icon: "picker", hint: "点一格，把它的颜色取过来" },
  { id: "eraser", label: "橡皮", icon: "eraser", hint: "点格子擦掉" },
  { id: "move", label: "移动", icon: "move", hint: "放大以后，按住拖着看别处" },
];
const PIXEL_HINTS: Partial<Record<PixelTool, string>> = {
  dither: "点一块地方，按选好的图案抖动填充",
  replace: "点一种颜色，把当前层的同色都换成当前颜色",
};
const THREE_TOOLS: { id: ThreeTool; label: string; icon: string; hint: string }[] = [
  { id: "rotate", label: "旋转", icon: "rotate", hint: "一根手指拖动旋转，双指缩放和平移" },
  { id: "pan", label: "平移", icon: "move", hint: "按住拖动整个画面，把屏幕外的城堡山水拖回来看；这只是本机视角" },
  { id: "voxel", label: "方块", icon: "cube", hint: "点草地放方块，点方块的面往上搭；拖动是旋转" },
  { id: "select", label: "选取", icon: "moveBlock", hint: "先选取，再换颜色、删除或移动；一指不旋转" },
  { id: "erase", label: "删除", icon: "eraser", hint: "点一个方块删掉它；拖动是旋转" },
  { id: "paint", label: "换块", icon: "fill", hint: "点一个方块，把它换成下面选好的" },
  { id: "line", label: "线条", icon: "curve", hint: "在平面上拖一条线；高度在左下角「工具」里调" },
  { id: "object", label: "物体", icon: "object", hint: "点物体选中，再点地面挪过去；加物体在左下角「工具」里" },
];
/** 像素3D and 3D are two tabs on one scene: blocks there, smooth things here. */
const PIXEL3D_TOOLS = THREE_TOOLS.filter((t) => ["rotate", "pan", "voxel", "select", "erase", "paint"].includes(t.id));
const SMOOTH3D_TOOLS = THREE_TOOLS.filter((t) => ["rotate", "pan", "select", "line", "object"].includes(t.id));
/** The upper bottom row is tools in all four tabs. These are only the
 *  defaults picked over from the toolbox; the user can pick their own
 *  in 「工具」 and the choice is remembered in shared settings. */
type CommonArea = "sketch" | "pixel" | "pixel3d" | "smooth3d";
/** How many 用户自选工具栏 buttons show at once; picking more is fine, the rest scroll sideways. */
const COMMON_TOOL_VISIBLE = 6;
const COMMON_DEFAULTS: Record<CommonArea, string[]> = {
  sketch: ["pen", "line", "eraser", "select", "move"],
  pixel: ["pen", "fill", "picker", "eraser", "move"],
  pixel3d: ["rotate", "pan", "voxel", "select", "erase"],
  smooth3d: ["rotate", "pan", "select", "line", "object"],
};
/** Functions from the same toolbox that can also be picked into that row. */
const COMMON_FUNCTION_IDS: Record<CommonArea, string[]> = {
  sketch: ["fn:width", "fn:solid", "fn:fit", "fn:expand", "fn:layers", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  pixel: ["fn:fit", "fn:expand", "fn:toolbox", "fn:layers", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  pixel3d: ["fn:camera", "fn:floor", "fn:height", "fn:symmetry", "fn:copytop", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
  smooth3d: ["fn:camera", "fn:floor", "fn:height", "fn:reset", "fn:save", "fn:export", "fn:video", "fn:settings"],
};


// Version rule: current v4.8, +0.1 every update. v4.8 不再被新版拽走、新图也不再迟迟刷不出来。查清了三件事：一是 Muse 在聊天里写回新版（比如像素3D的兰博）后，画板会在操控设备上自动打开对应区——制作中连写几版就连拽几次，用户已经切去照片区/AI图看别的，也会被拽回像素3D；二是照片区、AI图这些区的标签页以前不记在本机，页面一重开（切去语音聊天再回来也算）就按共享的画布模式落地，常常落在像素3D，看着像自己跳过去的；三是同步轮询在页面失焦时会被浏览器暂停、切回来又不马上刷新，照片新版取图失败一次还会被记成「已看过」永不重试，所以照片区停在旧图、AI图长时间小问号。现在：新版写回只在用户正停在画布区、且没在落笔时才自动打开；用户已在照片/AI/视频/音频/素材等区，或新版是几分钟前写的、迟到才同步过来的，只在信息区提示已同步到哪个区，不拽人，内容照样同步过去点标签就能看。本机记住自己最后停的区，重开回到原处，不再默认落像素3D。同步轮询失焦也继续、切回来马上刷新；照片取新版失败会自动重试、慢到的旧图不会盖掉新图，更新中会明说「正在更新到最新照片」；AI图读失败也会自动重试，不再一直小问号。全部作品和数据原样保留。 v4.7 打开不再白板：以前第一次打开、或刚更新完，手机要先把整个画板程序下完跑起来，这段时间屏幕是纯白的，标签页一个都不出，看着像坏了。现在页面一到就先出标签栏和「小卓画板正在打开…」，画布随后跟上；等太久（比如网络慢、手机里还留着旧页面）会明说原因并给出「重新打开」按钮，不再一直白着。3D、照片区、音频区、实时视频、素材管理、帮助这几个大区也改成点开才加载，打开时先只跑涂画，首屏快得多；各区功能、内容、保存规矩一点没变。 v4.6 整幅画一次传进来，不再一个点一个点念。以前 Muse 在聊天里生成一幅 32×32 像素画，要把 1024 格颜色逐个写进写回数据，7K、16K 两次都超了输出限、传不过来，最后只能降到 16×16。问题不在云机收不下（整幅才几 KB，一个小文件），在传法：一格一格、一笔一笔点列、一个一个方块、网格一个一个数字。现在四个区都有整幅一次传的入口，服务端展开：像素2D 传调色板加每行一串字符（32×32 约 1KB）；涂画传紧凑形状，曲线一条 path 字符串、服务端采样，闭合形状能填色，还能加到原画某一层或只换那一层、其他图层底图不动；像素3D 传范围填充（一条就是一整片地板/一面墙，空心只留外壳）和按层字符图；3D 平滑模型传参数化零件（身体、头、嘴各一项），服务端展开成网格。保存规矩和以前一样：新版本、原作不动、留在原文件夹（全新的进临时文件夹）、各设备同步、当前操控设备自动打开对应区；像素3D/3D 联动照旧（开着标待同步、切过去另一边跟上，关着各改各的，自己搭的方块不被模型覆盖）。AI图本来就是一句话提示词、照片视频音频本来就是整个文件传，没有这个毛病，不用改。历史记录也修了：以前在涂画区点右下角「历史记录」，顶部涂画标签的反白就没了，界面里也没有返回的地方，回不到进入前的状态；现在四个画布区打开历史记录时原标签保持反白，左上角有明显的「‹ 返回涂画/像素2D/3D/像素3D」，点了回到进入前那个区的原状态，不换作品、不改内容。 v4.5 音色包：提取一次，以后直接选音色包念文字。以前音色存在那个声音里、没有单独的文件，跟着声音走，每次念文字都要选回原声、重新提取。现在音频区有「音色包 · 选取音色念文字」：在声音列表里选中一段本人或家人说话的声音（安静、几十秒最好），起个名字、勾上声音本人同意，点「提取选中声音的音色，制作音色包」。提取快不快？只要几秒，不用等好长时间：画板在手机上挑出最清楚的一段人声（最多 30 秒，太短太安静会明说做不出来）、清成合成工具要的格式、量出音高这些特征封进包里，不用训练模型；慢的是念文字那一步合成，云机第一次装合成工具可能要等好一会儿，装好以后再念就快得多。说实话：现在的音色合成工具都是靠一小段参考声认人的，纯特征数据只对某一个模型有用、换个工具就废了，所以包里封着那段处理过的参考声和量出的特征——但原声文件从此不用保留，删掉也能用，也不用每次从音频文件提取。音色包是一个文件，属于音频区：素材管理「音频区」文件夹下面加了一个「音色」子文件夹专门放音色，包直接做进那里、永久保存，不进临时文件夹挨 7 天期限；行上写着音色包，能像别的作品一样移动、复制、收藏、删除（进临时文件夹垃圾桶），落在临时文件夹时勾选后「一键放到相应的目录」就方便地转回音频区的音色子文件夹；也能整包下载成一个文件备份，以后再「导入音色包」导回来。选取音色：音色包列表多选一，点圆圈选一个（记住选择、各设备一样，从素材管理点开一个包也是选中它回音频区），输入文字点「用选中的音色包念这段字」就行，念好的是声音列表里新的一条、不会自动选中，音色包原样留着反复用。只做本人或家人的声音、必须声音本人同意，不得冒充真人、名人或拿去骗人；云机合成工具装不上或跑不动会如实写清试了什么、卡在哪一步，绝不拿通用语音变个调冒充这个音色，音色包还留着以后能再试。 v4.4 转文字有了自己的文字区域，就在处理模块下面。转出来的文字如果是一篇很长的文章，塞在声音列表里不好看、也把列表撑乱；现在点了「转文字」，「跟 Muse 说怎么处理」这个模块的正下方马上新出现一个「转出来的文字」区域，先写着正在转、转好了全文就显示在这里，转好后全文就放在这个区域里，标着是哪个文件、多少字，文章再长也在区域的框里上下拖着看，下面的功能不被顶走，声音列表里一条还是一行文件、干干净净。文字跟着被转的那个文件走：选回这个文件，文字区域还在；选别的文件，就显示那个文件自己的文字（没转过就没有这个区域）；再转一次，转的时候下面先留着上次转的。聊天里跟 Muse 说转文字也一样放这里。原文件照旧不动。 v4.3 声音列表收成固定高度的小框，说明收进小问号，修改出来的新项不自动选中。文件可能会非常多，以前列表能占大半屏、把下面的功能顶到看不见；现在声音列表是一个固定高度的小区域（不管几个文件都这么高），在框里上下拖就能显示下面或者上面的内容，下面功能的位置不再被顶走；每一项也收紧成两行（名字一行、是什么/时长/格式/时间/来历一行），试听和删除还在右边。每项前面是一个多选一的圆形选项：点一下中间就有一个小点，就选择了这一项，好多个文件里只能选一个，下面全部功能都对选中的这一项操作。对选择的项做了修改——自己剪切、拼接、混音、音量变速、降噪，还是让 Muse 处理、去背景音、变调、转码——列表里就多出一个修改的项，但是新多出来那个还没有选中，只是多了一个项，选中的还是原来那个；想听新的或接着改新的，点它前面的圆圈选中它进行其他操作，这都是由用户控制的，画板不再替用户改选中。生成音效/音乐、找免费可商用也一样不抢选中；只有自己录音或上传一个新文件进来时才选中刚进来的这个。原始数据照旧绝不覆盖。界面也收紧了：声音播放下面的说明比较占空间，现在每块功能标题旁边有一个小问号图标，默认说明不显示，点一下才显示那些说明、再点收起（游戏音效/音乐、方案对比、人声分离·变调·音色、用这个音色念文字、自己编辑、下载到本地，还有最下面的音频区说明都是这样）；卡片和按钮的空隙也压小、波形压矮，功能和说明都好用，功能一个没少。 v4.2 音频区最上面有了声音列表，原始声音永远不被覆盖。以前自己剪切、降噪、变速这些手动编辑是直接改当前这段的：重新对这段声音做一次处理，之前的就被覆盖了，原始数据就没了；Muse 处理的和生成的虽然各存一份，却只在最下面一行行小按钮里，看不清哪条是哪条。现在音频区重新排版，最上面就是管理音频文件的「声音列表」，录音和上传音频也在这条上：一条文件一条文件，原始录音、上传原文件、每一次处理后的、新生成的音效和音乐、找来的免费可商用都各是一条，每条写清它是什么、时长、格式和时间，处理后的还写着由哪个文件处理、做了什么，配合选中的声音生成的也写着配合的是哪个；每条能直接试听，也能单独删除（进临时文件夹这个垃圾桶，期限内能找回，其他条不动）。列表里是多选一：好多个文件在里面，但只能选一个（圆点单选，不是多选勾选），选中的那条框起来、写着「选中的」。下面全部功能都对选出的这个文件操作——波形播放、让 Muse 按一句话处理、转文字、给视频配音、人声分离、变调、用这个音色念文字、自己剪切拼接混音音量变速淡入淡出均衡降噪、生成音效音乐时配合的声音、下载到本地，全是选中的这个。原始数据留着：录音和上传进来就是原始文件，之后不管自己编辑还是 Muse 处理（转码也算），处理好的都另存成列表里新的一条并标明来历，绝不覆盖原文件；新生成的音效、音乐和找来的也都各自一条保留下来。用户可能要拿同一段原始声音试各种处理、生成音效、生成音乐：处理得不满意，选回原始文件换种处理再来，以前每一次的效果也都还在列表里能选回来听、接着改。自己编辑或 Muse 处理好会自动选中新条马上能听（Muse 处理期间你已经选了别的文件就不抢）；生成音效音乐时选中不被抢走，还是原来那个文件，所以换方案再生成仍然配合同一段声音，合要求的再在列表或「方案对比」里选中它。设置里的「配合录制的声音」改成「配合选中的声音」：以前按最近一段录音配，现在按列表里选中的那个文件配，选哪个就是哪个。保留期限还是原来的规矩：新文件先在临时文件夹（默认 7 天，处理后的跟着原文件所在文件夹走），想永久留就在素材管理里移到「音频区」默认文件夹、自建文件夹或收藏。以前已经有的音频也都进列表，按它们原来的记录标出是原始的、处理后的还是生成的。 v4.1 生成音乐和音效可以选方案，还能几个方案一起生成来对比，界面还是原来那样简洁。以前点「生成音乐」只有一种做法，效果不满意也只能再点一次碰运气。现在「找免费可商用」按钮右边那个空位置加了一个小设置图标，选项全放在设置里面，主界面不堆东西：点开最上面是「配合录制的声音」，默认勾上、也可以把勾去掉——勾着时，生成音效、生成音乐、找免费可商用这三个选择都跟录制的声音配合着用，按最近一段录音的时长、音量和内容来配（音乐盖得住录音、音量压在录音下面不抢人声，音效长短音量配得上，找免费的也按录音的气氛挑），录音本身一点不动，没有录音就按描述单独做；下面是「音乐生成方式」六个可多选：旋律合成（主旋律加和弦、低音、轻鼓，普通关卡背景音乐）、8-bit 芯片音（方波和噪声鼓，老游戏机那种复古声）、钢琴式（钢琴式合成音色加分解和弦，抒情干净）、环境氛围（长音垫底慢慢变，没有强节拍）、电子节奏（合成贝斯、鼓机节拍、快速琶音，推进感强）、管弦式编排（弦乐式长音加铜管式主旋律，气势大）；再下面是「音效生成方式」五个可多选：写实合成（模拟金属、木头、水、风）、8-bit 复古、卡通夸张、界面提示音、电影感。勾几个就按同一描述独立生成几段、互不覆盖（每组至少留一个，默认音乐旋律合成、音效写实合成），选择会记住、各设备一样；都是 Muse 在云机上用不同音色和做法真正合成的，不是真人演奏或真实录音、也不是换个标题交差，音乐没写时长默认约 30 秒、能循环。生成好的排在下面的「方案对比」里：同一描述的各个方案在一起，每段写清方案名和时长（配合录音做的也标出来）、都有播放键逐段试听（播一段时其他自动停），还没好的写着正在生成，没做出来的写清原因；看哪个合要求，点「打开这段」就打开成当前音频去编辑或下载。生成后描述还留着不清空：效果不满意，点设置图标换几个方案再生成就行，不用重打描述，之前的几段也不会被覆盖，后补的方案按同一描述排进同一组对比。想长留挑中的那段，照旧在素材管理里移到「音频区」默认文件夹、自建文件夹或收藏。 v4.0 音频区的「让 Sunny 马上生成」改成「让 Muse 生成」：这个画板可能换成其他人在用，每个人的助手名字不一样，所以音频区里看得见的文字——生成按钮、去找免费可商用的、跟 Muse 说怎么处理、正在处理这些提示——都统一写 Muse，不写某个人的助手名字。只是文字，生成、找免费可商用、云机处理这些功能一点没变。 v3.9 素材管理勾选作品就能复制、移动、删除，文件夹也能整个操作，还有返回上一层。以前勾选后操作栏埋在列表最下面、看不见，也没有复制；现在只要勾选了作品，屏幕最下面就固定出一条操作栏——复制、移动、删除、清空选择在第一排，批量下载、加标签、收藏这些在下面。停在「全部」、进到任何一个文件夹（默认文件夹、自建文件夹、子文件夹、临时文件夹）、未分类和搜索结果里都一样有这些操作。点复制或移动，先选目的地文件夹（临时文件夹、九个默认文件夹、自建文件夹和子文件夹、未分类都能选）。复制的是一份独立副本，内容、图片/视频/音频文件、标签、收藏、撤销历史都跟着，改副本不动原件；复制到自己所在的文件夹会起「副本」名。目的地里面如果已经有一样名称的文件，不会自己盖掉：逐个弹窗，写清文件名，问你是否替换这一个——「替换这一个」或「不替换，跳过这一个」；有好多个重名时，弹窗里还有一个勾选项「后面遇到重名的也这样处理」，勾上后面就不再一个个问，不勾就一个个问，弹窗上也写着这是第几个。移动和复制一个规矩。被替换掉的旧文件不是销毁，放进临时文件夹，默认 7 天内还能找回；取消整个复制/移动就什么都没动。电脑上把作品拖进文件夹也走同一条重名询问。删除直接删，不弹窗：勾选了点删除马上删进临时文件夹这个垃圾桶（收藏的和已经在垃圾桶里的照旧跳过并告诉你），期限内能找回；临时文件夹里「永久删除选中的」因为找不回，仍先写清数量再确认。文件夹点「操作」可以连同子文件夹和里面的全部内容整个复制、移动或删除：复制到和移动到都要先指定目标文件夹（最外层或别的文件夹，不能放进它自己或它的子文件夹）；目标文件夹下面如果有相同名称的子文件夹，就把里面的内容合并进去（同名子文件夹也一路合并，没有的子文件夹照样过去），合并过程中文件有重名，一样逐个弹窗问是否替换、一样有「后面遇到重名的也这样处理」的勾选项，被替换的旧文件进临时文件夹，移动时没替换的还留在原文件夹里；「删除整个文件夹（连里面的内容）」直接删，内容进临时文件夹、期限内能逐个找回，只删文件夹、作品移到上一级的旧按钮还在。临时文件夹和九个默认文件夹是系统自带的，可以整个复制，不能移动或删除。进到文件夹后路径最前面有「‹ 返回上一层」，点一下回到上一层文件夹，最外层就回到全部；路径上的每一级照样能直接点。 v3.8 素材管理最下面的作品改成一行一个：「全部」下面确实是所有作品，包括临时文件夹、九个默认文件夹、自建文件夹和未分类里的，以前是大缩略图网格，作品多了要拖很久；现在一进来就是一行一个——勾选框、能分辨是谁的小图、名字、类型/大小/时间/标签、在哪个文件夹和还剩几天自动删除，右边下载（已删除的是找回）和管理，标题写清「含各文件夹」。进到某个文件夹、搜索结果也都是一行一个；想看大图点「网格」还在。排序补了按名称（文件名，中文按拼音、数字按数值）和按类型（标签顺序分组、同类型按名称），类型筛选保留——先筛再排；搜索、多选、移动、拖拽都没变。 v3.7 新建文件夹弹窗里的确认按钮改成「创建」：点「新建文件夹」（或「新建子文件夹」）弹出的界面里，填好名字后点的那个按钮以前写「建好」，现在明着写「创建」。只是按钮文字，建文件夹、同时建角色/物品/怪物/场景子文件夹、默认永久保存这些功能一点没变。 v3.6 「管理临时文件夹中的内容」改成一行一个：以前是大缩略图卡片，一页显示不了多少个；这里是来挑选内容的，不用仔细欣赏图，现在每个内容占一整行——勾选框、一个能分辨是谁的小图、名字、类型/大小/时间/标签和还剩几天自动删除，点哪一行就勾选哪一个，同一页能看多得多的内容。上面说明也收短、「一键放到相应的目录」和「永久删除选中的」并排，给列表让地方。搜索、全选、一键按区放到相应目录、永久删除选中的确认都和以前一样，其他地方的网格/列表没动。 v3.5 「管理」按钮改成「管理临时文件夹中的内容」，操作收清爽了。素材管理最上面那个按钮以前只有「管理」两个字，现在明着写「管理临时文件夹中的内容」（手机上和「清空临时文件夹中的内容」并排各占一半，不挤出屏幕）。点开只看临时文件夹，勾选内容后点「一键放到相应的目录」，每份就按自己的区分别放进涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区相应的目录（默认文件夹，永久保存、不自动删除；3D 场景按现在显示的是平滑 3D 还是像素3D，已删除的放出去就是找回，没勾选的不动）；不要的仍可以「永久删除选中的」，同样先写清数量、大小、收藏和不能删的再确认。这个按钮里面不再选自建文件夹：放进相应目录后点「完成」回到全部，进一步进到这些目录里面对内容做操作，这时候选中内容点「移动」（或单个内容「管理」里点「移动到文件夹」），再移到用户自己建的文件夹。 v3.4 素材管理可以一键清空临时文件夹。以前只有到期后「现在清理」和垃圾桶里单个作品的「彻底删除」，没有类似清空垃圾桶的操作；现在素材管理最上面「临时文件夹 · 7 天自动删除」按钮旁边就有「清空临时文件夹中的内容」。点一下先看清会永久删除多少个、约释放多少空间，其中已经点过删除的和还没点删除的临时内容各多少个，里面有收藏也会明着写出来；确认了才真删，文件和撤销记录一起销毁、找不回，取消什么都不动。临时文件夹里也放着新建和正在打开的内容，所以正在打开、正在使用或处理中的会留下，被保留作品或其撤销记录引用的原图也留下，确认框会写清各留多少个，这样不会把当前画布清掉，也不会让项目作品缺图；等它们不再使用后，再清空就能删。其他文件夹和未分类不动，确认后刚进来的新内容也不会被这次删掉。清空按钮右边还有「管理」：点一下弹出临时文件夹管理界面，只看临时文件夹，勾选内容后可以选择性永久删除（同样先写清数量、大小、收藏和不能删的，再确认，没勾选的不动），也可以转移到其他文件夹或未分类（已删除的转出去就是找回，按新文件夹期限走）；单个临时内容在自己的「管理」里也能转移。素材管理原来的「新建项目」改显示为「新建文件夹」，避免歧义，建文件夹和子文件夹的功能不变。素材管理还有九个和内容标签区一一对应的默认文件夹：涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区，按标签顺序排在临时文件夹后面，永久保存、不自动删除，名字不改、不能删，可以建子文件夹。新建和删掉的内容仍先按原规矩进临时文件夹，已有作品不会自己乱搬；在清空按钮右边的「管理」里勾选后点「转移到对应默认文件夹」，每份就按自己现在的区一键分别归位（3D 场景按现在显示的是平滑 3D 还是像素3D），已删除的转出去就是找回；也可以自己选默认文件夹、自建文件夹或未分类。 v3.3 AI图历史和联动都不用弹窗，旧内容自动进临时文件夹：每条 AI 历史都是生成的内容和当时的提示词放在一起（风格、尺寸、时间也跟着），同一提示词抽出的不同图各是一条。点一条历史直接换：换之前当前正在编辑的提示词、风格、尺寸和图片先自动放进临时文件夹成一条「覆盖前留下的」AI 历史（还没生成过的修改也留得住，本来原样在临时文件夹不重复存），再把当前大图、提示词、风格和尺寸换成点选的那条，默认 7 天内能选回来；再生成、清空之前也先自动留住当前内容。AI图和涂画单向联动开关（AI图区，默认关着）：因为 AI图有提示词、笔画变不回提示词，只从 AI图把内容导到涂画区，涂画永不反过来改 AI图/提示词/历史；AI区开关那里可选图层（默认底图、最底下，也可选当前涂画已有图层；只换选中的那个图层，其他图层包括底图都保留不动，描摹半透明），开着时当前图、新生成的和点选历史的那张导到所选层，改设置时当前图也按新层直接联动，手动「放到画板继续画/半透明描摹」走同一条路。联动不需要确认，并解决冲突：只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进临时文件夹，原作品点撤销也能退回。这样能在底图之上再放 AI图。涂画联动在照片区和 AI图之间二选一，两个开关默认都关着，打开一个、原来开着的另一个自动切成关闭，两个开关旁边和拨动消息里都说明。联动开关不放在涂画区（涂画底栏原来那个照片小开关去掉），只放在 AI区和照片区，涂画信息区只写当前联动状态。照片新拍/上传/打开/实时帧/Muse 后台新版/手动描摹也一样直接联动，只换选中层、那一层旧内容单独进临时文件夹；改已在所选层里的同一张，那一层跟着变、笔画不动。照片区开关那里同样可选图层（默认底图、最底下，已有层只换选中的那个图层、其他图层包括底图都保留不动，开着时改设置当前照片也直接联动）；照片区去掉重复的涂画标注/加文字，点「去涂画区编辑当前照片」在涂画区画线、形状、文字、橡皮，笔画留在涂画图层不写回原图，照片区只留裁剪、旋转、翻转、马赛克、局部模糊、调色和撤销。v3.2 照片和涂画联动有了看得见的开关（照片区一整行、涂画底栏小开关，同一个开关，默认关着，状态写明开还是关）：关着时拍照、上传、打开别的照片、改照片都不会动涂画——以前底图层直接指着照片、照片原地改了涂画会跟着变（页面缓存着，常常重开才看得见），现在改照片之前服务端先把垫着这张的涂画换成冻结副本。开着时当前照片垫到涂画笔画下面，新拍/上传/打开的、实时帧进照片区的、Muse 改好的新版自动联动过去，改已经在涂画里的这张底图跟着变、笔画不动。每次新照片联动过去或点「涂画描摹」之前，涂画原来的整幅先放进素材管理临时文件夹（标题带「联动前」，期限从这一刻起算默认 7 天），绝不直接覆盖丢失；期限内去临时文件夹点开就能选回来继续画，提到其他文件夹或收藏长留。涂画满 12 层又没有联动层时不联动、不改原内容，明着告诉用户。v3.1 顶部标签把像素3D和3D的位置交换：涂画、像素2D、3D、像素3D——真实的在前，像素的紧跟在后面，两组一个规矩；素材管理的类型筛选同序。只是位置，两个区的内容、联动和操作一点没变。v3.0 照片上那个「上下拖」把手去掉（不是缩小了事）：它挡住了照片很大一块，框选裁剪右边看不见也框不过去。上下拖界面改双指点住照片拖（第二根手指落下作废单指在拖的框/笔迹/待落文字，等确认的裁剪框不动），单根手指不拖界面、留给裁剪框选和标注；照片左右小小空白（边框+页边空条）正中央各一个 18px 小拖动把手（箭头+防滑纹），与照片零重叠、不覆盖内容区，单指拖哪个都滚界面。照片上不浮任何东西，工具提示改成照片上面单独一条带「取消/退出」键；点工具键自己回到照片（加文字没写字先留在下面）。v2.9 照片裁剪有了确认键：以前裁剪是松手直接生效、根本没有确认按钮，框选完找不到确认。现在点「裁剪」界面自己回到照片，照片上出提示；在照片上按住拖出要保留的框，松手不裁，框留着、框外压暗，屏幕下方固定出现「取消」和「确认裁剪」（写着框的尺寸，不用拖界面去找），点了确认才真裁并自动保存，取消照片没动，不满意直接重新拖一个框，裁错了撤销能回来；马赛克/模糊还是松手生效。v2.8 临时文件夹就是垃圾桶：所有区点删除整份内容（照片、录音/音频、实时帧，素材管理里的涂画/像素/3D/AI图/视频等任何作品）都不是马上销毁，整份原样放进素材管理临时文件夹、标上已删除、从自己那个区消失，期限从点删除那一刻起算（默认7天，设置改过按实际天数）；拍了一张不合适删掉、后面拍的还不如第一张，就去临时文件夹点开找回（卡片上有「找回」，点图是找回并打开，提到其他文件夹或收藏也算找回），七天没找回没提走每日清理才真删，收藏过的点删除也一样，还垫在底图层里的原图先不自动删；垃圾桶里也能明着彻底删除，到期清理是真删不再进一遍垃圾桶。画布里橡皮/删选区图层方块靠撤销，实时帧滚动100张和视频新版覆盖旧版是自动轮换、不进垃圾桶。照片区右边加拖拽把手：照片占满内容区时点住写着「上下拖」的小把手向上拖，下面的信息提示词和功能跟着手指拉出来，向下拖回来、点一下往下看一截；照片区最下面的说明也写清把手和删除进临时文件夹七天找回。v2.7 照片区顺序重排：有照片时照片在内容最上面（拍照/上传/打开版本后界面自己拉回最上面，不用往上拖；照片本身先不做点住拖拽，点住边框上下拖拉界面），没照片上面什么都不显示、不占空白；照片下面先是拍摄信息（手机拍摄、日期、尺寸、原图/手机摄像头）和删除键（有照片才显示），接着是针对这张照片的提示词框（「跟 Muse 说怎么改」+「让 Muse 按这句改」），用户打字自动存、Muse 在聊天里用 setPhotoPrompt 放内容或改那句，同一份文字两边都能看能改，正在打的字不被顶掉；功能在提示词下面，说明文字移到所有功能最下面。v2.6 AI图清空与抽卡历史：「清空提示词」同时收起当前效果图（提示词和当前图一起同步清空，风格尺寸不动，生成过的图不删）；同一提示词可反复「再生成一张」，服务端每次新建独立图片、绝不覆盖前面的，重复生成时要求换构图/视角/细节；生成过的图全部在下方按缩略图网格显示（手机3列、大屏更多列），点缩略图就选中喜欢的那张成当前大图，提示词风格尺寸一起回来，对比保留。v2.5 初始化确认改成弹出对话框：不管从上面那条「用户自选工具栏」、工具箱点「初始化」，还是尺寸行下点「清空并恢复默认」，都在当前界面上弹出对话框，写清旧内容去向和按本机算出的新尺寸，下面两个选项「取消」/「确认清空并恢复默认」；不再跳回左下角「工具」界面再滚过去：手机上工具抽屉自动让开、对话框直接弹在画布上，取消什么都不动、直接回画布，不用再点收起，四个区都一样，存旧失败的原因也写在对话框里可以重试；初始化功能本身（旧内容先放临时文件夹、一键清空、按本机画布区定尺寸）不变。v2.4 工具箱里使用和打勾分开：每个工具/功能左边是名字、右边是独立小框，点名字直接用（工具马上选中，手机抽屉收起回画布；初始化直接打开并滚到清空并恢复默认确认，不用先选进工具栏），点小框打勾才放进上面那条「用户自选工具栏」、再点拿掉，两边互不影响；自选可多选不限个数，那一行默认显示最左边六个、更多左右滑动。v2.3 四区左下角都是同一个「工具」，点开一堆工具、点收起回去（像素3D/3D不再有右边的「更多」、工具不再散在底下）；手机最下面全部两行压矮，上面一行四区都是工具（有默认选过去的，用户能在「工具」里从工具箱选过去/拿掉、最多6个并记住），下面一行工具/颜色/图层或当前工具+联动/撤销/重做/全屏，大屏同一套按钮一行，3D精度只留内容区左下角。四个区各有「清空并恢复默认」：两步确认，旧内容先整幅放进素材管理临时文件夹（期限从这一刻起算、默认7天，移走/收藏长久保留，存不上就不清），再另开空白一键清掉当前幅/场景全部内容（涂画全部图层底图笔迹、像素2D全部帧层、像素3D/3D同一场景方块平滑模型物体线条一起），按本机现在这块画布区重新定原始尺寸（涂画=画布区实际像素含像素密度、封顶2700×3300；像素2D短边每格约12 CSS像素取8的倍数16—96；3D短边每格约12.5取8的倍数32—64长宽高同数），本机视角/相机复位；新空白走普通 commit，自动保存、跨设备同步、撤销也能退回清空前，素材管理别的作品、工具颜色联动开关不动；空区照样能点，第一次使用先用它按本机初始化。v2.2 左下角坐标和大小之间用斜杠 / 分割、不用点号，那块背景完全透明只留文字、不遮画布（画布/3D底色都是浅的，文字深色两种模式都读得清）。v2.1 四个区左下角都是坐标在前、空间/画布大小在后（如 x:1,y:2,z:3/32×32×32），设置预览一样。v2.0 3D左下角改实际精度（模型顶点坐标存到0.001格，默认32格空间显示32000×32000×32000，扩充跟着变；像素3D仍是格数），像素2D/像素3D/3D左下角去掉「格」只留长宽高数字。v1.9多设备：在线设备列表+当前操控设备多选一（默认语音聊天与画板同开的那台），内容云端同一份各台同步、标签页和本机平移缩放视角各台自己的；四个区显示当前尺寸并可向外扩充，左下角小字显示操作坐标且字号可调，像素3D/3D可单选多选后换色、删除或整组移动，涂画可框选/套索抓取（也可口述让 Sunny 抓）并在导出旁导入图片。
const APP_VERSION = "v4.8";
const APP_UPDATED = "2026-12-19";

function todayLabel() {
  const d = new Date();
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
function timeLabel(iso: string) {
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, "0")).join(":");
}
function defaultTitle(mode: Mode) {
  return `${mode === "sketch" ? "涂画草稿" : mode === "pixel" ? "像素2D草稿" : "3D 草稿"} ${todayLabel()}`;
}

// ---- 本机视角：临时的显示参数，只属于这台屏幕 ----
// The same project on a monitor, an iPad and a small phone is one cloud
// document; what differs is where each screen looks. Tab, pan/zoom and
// the 3D camera are temporary per-device parameters in board_devices on
// the server — never in the document, never in shared settings, expired
// after a day offline — so dragging the castle across a phone moves
// nothing for anybody else and touches no project content.
/** The sheet always covers the canvas: at 1x it is exactly the whole
 *  sheet, zoomed in it can be dragged until any edge, never lost. */
function clampView(v: PixelView, w: number, h: number): PixelView {
  const scale = Math.min(6, Math.max(1, v.scale));
  if (scale === 1) return { scale: 1, x: 0, y: 0 };
  return {
    scale,
    x: Math.min(0, Math.max(w - w * scale, v.x)),
    y: Math.min(0, Math.max(h - h * scale, v.y)),
  };
}
function zoomViewAt(v: PixelView, factor: number, cx: number, cy: number, w: number, h: number): PixelView {
  const scale = Math.min(6, Math.max(1, v.scale * factor));
  return clampView({
    scale,
    x: cx - ((cx - v.x) / v.scale) * scale,
    y: cy - ((cy - v.y) / v.scale) * scale,
  }, w, h);
}

// ---- 清空并恢复默认: the original size, measured on this device ----
// The yardstick is the board area this screen is actually giving the
// canvas right now (CSS pixels, the same box the canvas is fitted into),
// not a guessed device model: a phone, an iPad and a monitor each get
// the room they can really show, and rotating or resizing first simply
// measures the new area. The caps keep a huge monitor from handing the
// phone that syncs the same work something it cannot carry; 四周扩充 /
// 扩地板 / 加高度 can always grow past the starting size afterwards.
/** 涂画: the board area's real pixels, screen density included, so the
 *  fresh sheet has this screen's own shape at its own sharpness (a tall
 *  phone gets a tall sheet, a monitor a wide one), scaled down whole —
 *  shape kept — if it would pass the sheet maximum. Rounded to tens. */
function factorySketchSize(availW: number, availH: number, dpr: number) {
  const density = Math.min(3, Math.max(1, Number.isFinite(dpr) && dpr > 0 ? dpr : 1));
  let width = availW * density;
  let height = availH * density;
  const fit = Math.min(1, MAX_SKETCH_W / width, MAX_SKETCH_H / height);
  width *= fit;
  height *= fit;
  const round10 = (v: number, max: number) => Math.min(max, Math.max(300, Math.round(v / 10) * 10));
  return { width: round10(width, MAX_SKETCH_W), height: round10(height, MAX_SKETCH_H) };
}
/** 像素2D is a square grid, so the short side decides: about 12 CSS
 *  pixels a cell (a fingertip can still hit one), in steps of 8 — a
 *  phone lands back on 32, a big screen starts roomier, never past 96. */
function factoryPixelSize(availW: number, availH: number) {
  return Math.min(96, Math.max(16, Math.round(Math.min(availW, availH) / 12 / 8) * 8));
}
/** 像素3D/3D share one room, so one number for length, width and height:
 *  the short side at about 12.5 CSS pixels a block, in steps of 8 — a
 *  phone lands back on 32×32×32, a big screen up to 64×64×64. Even and
 *  inside 32..128, as the server requires of any space. */
function factoryThreeSpace(availW: number, availH: number) {
  const n = Math.min(64, Math.max(32, Math.round(Math.min(availW, availH) / 12.5 / 8) * 8));
  return { width: n, depth: n, height: n };
}

// ---- 信息区: the single line at the very top ----
// Normally it cycles through the version, the open drawing, the autosave
// time and storage: each line slides in from the right, rests long enough to
// read, then flows out to the left. A job in progress (video / AI image /
// a slow sync) takes the line over the same way and stays put; when the job
// finishes its line flows out to the left and the everyday lines come back
// in from the right. Long lines pan sideways while they rest so the whole
// description can be read without the row ever growing.
type InfoItem = {
  id: string;
  text: string;
  tone?: "normal" | "task" | "done" | "error" | "expiry";
  strong?: boolean;
  urgent?: boolean;
  dwellMs?: number;
  /** Fixed shortcut beside the scrolling line (the line itself moves). */
  action?: { label: string; onClick: () => void };
};
type ShownInfo = {
  item: InfoItem;
  source: "normal" | "priority";
  phase: "enter" | "dwell" | "exit";
  cycle: number;
};

function infoTaskText(label: string, detail: string, ongoing = true) {
  const clean = detail.replace(/\s+/g, " ").trim().replace(/[。…]+$/, "");
  if (!clean) return ongoing ? `${label}…` : label;
  const shown = clean.length > 72 ? clean.slice(0, 72) : clean;
  return `${label}：${shown}${ongoing || clean.length > 72 ? "…" : ""}`;
}

function InfoArea({
  normalItems,
  priorityItems,
  className,
}: {
  normalItems: InfoItem[];
  priorityItems: InfoItem[];
  className: string;
}) {
  const propsRef = useRef({ normalItems, priorityItems });
  propsRef.current = { normalItems, priorityItems };
  const [shown, setShown] = useState<ShownInfo | null>(() => {
    const item = priorityItems[0] ?? normalItems[0];
    return item
      ? { item, source: priorityItems[0] ? "priority" : "normal", phase: "dwell", cycle: 0 }
      : null;
  });
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const cycleRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [overflow, setOverflow] = useState(0);

  const chooseNext = (after: ShownInfo | null): ShownInfo | null => {
    const { normalItems: normal, priorityItems: priority } = propsRef.current;
    const source = priority.length ? "priority" : "normal";
    const items = priority.length ? priority : normal;
    if (!items.length) return null;
    let item = items[0];
    if (!items[0]?.urgent && after?.source === source && items.length > 1) {
      const at = items.findIndex((i) => i.id === after.item.id);
      item = items[at >= 0 ? (at + 1) % items.length : 0];
    }
    if (!item) return null;
    cycleRef.current += 1;
    return { item, source, phase: "enter", cycle: cycleRef.current };
  };

  // New work (or finished work) interrupts whatever is resting: the line on
  // screen flows out to the left first, then the next one comes in.
  const priorityKey = priorityItems.map((i) => `${i.id}:${i.urgent ? 1 : 0}`).join("|");
  useEffect(() => {
    const current = shownRef.current;
    if (!current) {
      setShown(chooseNext(null));
      return;
    }
    if (current.phase === "exit") return;
    const priority = propsRef.current.priorityItems;
    const shouldExit = priority.length
      ? current.source === "normal"
        || !priority.some((i) => i.id === current.item.id)
        || Boolean(priority[0]?.urgent && priority[0].id !== current.item.id)
      : current.source === "priority";
    if (shouldExit) setShown({ ...current, phase: "exit" });
    // Runs when the set of jobs changes; everything else is read from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priorityKey]);

  useEffect(() => {
    if (!shown) return;
    if (shown.phase === "enter") {
      const t = setTimeout(
        () => setShown((s) => (s && s.cycle === shown.cycle ? { ...s, phase: "dwell" } : s)),
        560,
      );
      return () => clearTimeout(t);
    }
    if (shown.phase === "exit") {
      const t = setTimeout(() => setShown(chooseNext(shown)), 460);
      return () => clearTimeout(t);
    }
    const priority = propsRef.current.priorityItems;
    // One job on its own stays in the 信息区 until it is done.
    if (shown.source === "priority" && priority.length === 1 && priority[0]?.id === shown.item.id) return;
    const dwell = shown.item.dwellMs ?? (shown.source === "priority" ? 4600 : 3000);
    const t = setTimeout(
      () => setShown((s) => (s && s.cycle === shown.cycle && s.phase === "dwell" ? { ...s, phase: "exit" } : s)),
      dwell + Math.min(5000, overflow * 14),
    );
    return () => clearTimeout(t);
    // chooseNext reads the latest items from a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, overflow, priorityKey]);

  const liveItem = shown
    ? (shown.source === "priority" ? priorityItems : normalItems).find((i) => i.id === shown.item.id) ?? shown.item
    : null;

  useLayoutEffect(() => {
    const measure = () => {
      const box = containerRef.current;
      const text = textRef.current;
      if (!box || !text) return;
      const extra = text.scrollWidth - box.clientWidth;
      setOverflow(extra > 4 ? extra + 4 : 0);
    };
    measure();
    const box = containerRef.current;
    if (!box) return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [liveItem?.text, liveItem?.action?.label, shown?.cycle]);

  return (
    <div role="region" aria-label="信息区" className={`flex items-center gap-1.5 ${className}`}>
      <div ref={containerRef} className="relative h-full min-w-0 flex-1 overflow-hidden">
      {shown && liveItem && (
        <div key={shown.cycle} className={`info-area-item info-area-${shown.phase}`}>
          <span
            ref={textRef}
            className={`info-area-text ${overflow && shown.phase !== "enter" ? "info-area-text-pan" : ""} ${
              liveItem.tone === "error" || liveItem.tone === "expiry"
                ? "text-[#c62f2f] dark:text-[#ff8a8a]"
                : liveItem.strong || liveItem.tone === "task" || liveItem.tone === "done"
                  ? "text-[var(--text)]"
                  : "text-[var(--dim)]"
            } ${liveItem.strong || liveItem.tone === "task" || liveItem.tone === "done" || liveItem.tone === "expiry" ? "font-bold" : "font-semibold"}`}
            style={{
              "--info-overflow": `${-overflow}px`,
              "--info-pan-duration": `${Math.max(3.2, Math.min(10, 2.2 + overflow / 65))}s`,
            } as CSSProperties}
          >
            {liveItem.tone === "task" && (
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden="true" />
            )}
            {liveItem.tone === "expiry" && (
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[#e23b3b]" aria-hidden="true" />
            )}
            {liveItem.tone === "done" && (
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#2e9e5b]" aria-hidden="true" />
            )}
            <span>{liveItem.text}</span>
          </span>
        </div>
      )}
      </div>
      {liveItem?.action && (
        <button type="button" onClick={liveItem.action.onClick}
          className="h-6 min-h-0 shrink-0 rounded-md bg-[#e23b3b] px-2 text-xs font-bold text-white">
          {liveItem.action.label}
        </button>
      )}
    </div>
  );
}


/** Drop points that sit almost on the line between their neighbours. */
function slimPts(pts: Pt[]): Pt[] {
  if (pts.length < 3) return pts;
  const out: Pt[] = [pts[0] as Pt];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1] as Pt;
    const b = pts[i] as Pt;
    const c = pts[i + 1] as Pt;
    const dx = c.x - a.x;
    const dy = c.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const off = Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) / len;
    if (off > 1.6 || Math.hypot(b.x - a.x, b.y - a.y) > 60) out.push(b);
  }
  out.push(pts[pts.length - 1] as Pt);
  return out;
}

/** Sync queries must keep polling while the voice-chat overlay or the
 *  chat view has the board unfocused, and refresh the moment the user
 *  comes back. The SDK defaults (30s stale, no focus refetch) plus
 *  TanStack pausing interval refetches on blur are why a photo/AI
 *  write-back could sit unseen for minutes (v4.8). */
const SYNC_QUERY = {
  staleTime: 0,
  refetchOnWindowFocus: true,
  refetchIntervalInBackground: true,
} as const;

/** This screen's own last area, kept on the device: reopening the board
 *  (or coming back from a voice chat, which remounts the page) returns
 *  to where this screen left off instead of landing on the shared
 *  canvas mode — which read as "it keeps switching to 像素3D by itself"
 *  whenever the last canvas mode was three (v4.8). */
const LAST_AREA_KEY = "tu-hua-ban-last-area";
const RESTORABLE_SHEETS = ["ai", "photo", "video", "audio", "live", "gallery", "settings", "help"] as const;
type RestorableSheet = (typeof RESTORABLE_SHEETS)[number];
function readLastArea(): { mode: Mode | null; sheet: RestorableSheet | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_AREA_KEY) ?? "null") as { mode?: unknown; sheet?: unknown } | null;
    return {
      mode: raw?.mode === "sketch" || raw?.mode === "pixel" || raw?.mode === "three" ? raw.mode : null,
      sheet: RESTORABLE_SHEETS.includes(raw?.sheet as RestorableSheet) ? (raw?.sheet as RestorableSheet) : null,
    };
  } catch {
    return { mode: null, sheet: null };
  }
}

/** Sunny versions this screen has already seen, kept across remounts so
 *  a version written minutes ago can never be treated as just-made and
 *  yank the user to its area again (v4.8). */
const SEEN_SUNNY_KEY = "tu-hua-ban-seen-sunny";
function readSeenSunny(): Set<number> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_SUNNY_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number") : []);
  } catch {
    return new Set();
  }
}
function writeSeenSunny(seen: Set<number>) {
  try {
    localStorage.setItem(SEEN_SUNNY_KEY, JSON.stringify([...seen].slice(-300)));
  } catch { /* private mode: the in-memory set still guards this session */ }
}

/** An AI picture that retries itself: one failed blob fetch used to
 *  leave the browser's broken-image "?" up for good, because every poll
 *  returned the same URL and React never re-set the src (v4.8). */
function AiRetryImage({ src, alt, className, lazy }: { src: string; alt: string; className?: string; lazy?: boolean }) {
  const [retry, setRetry] = useState(0);
  useEffect(() => { setRetry(0); }, [src]);
  const shown = retry === 0 ? src : `${src}${src.includes("?") ? "&" : "?"}retry=${retry}`;
  return (
    <img
      src={shown}
      alt={alt}
      loading={lazy ? "lazy" : undefined}
      className={className}
      onError={() => {
        if (retry < 8) setTimeout(() => setRetry((r) => r + 1), 1200 * (retry + 1));
      }}
    />
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [mode, setModeState] = useState<Mode>("sketch");
  const [boardLoaded, setBoardLoaded] = useState(false);
  const [sketchTool, setSketchTool] = useState<SketchTool>("pen");
  const [pixelTool, setPixelTool] = useState<PixelTool>("pen");
  const [threeTool, setThreeTool] = useState<ThreeTool>("voxel");
  const [color, setColor] = useState("#1b2537");
  const [commonTools, setCommonTools] = useState<Record<CommonArea, string[]>>(COMMON_DEFAULTS);
  const [width, setWidth] = useState(8);
  const [filled, setFilled] = useState(false);
  const [notice, setNotice] = useState("");
  const [openTempNonce, setOpenTempNonce] = useState(0);
  const [showExpiryReminder, setShowExpiryReminder] = useState(false);
  const [sheet, setSheet] = useState<null | "export" | "gallery" | "text" | "pixelTools" | "layers" | "ai" | "video" | "settings" | "photo" | "audio" | "live" | "help" | "history">(null);
  // 历史记录 is opened from one of the four canvas areas and is not a tab
  // of its own: remember where it was opened from so that tab stays lit
  // and 「‹ 返回」 lands back on exactly that area, work untouched.
  const [historyFrom, setHistoryFrom] = useState<{ mode: Mode; view: "voxel" | "smooth" | "model"; label: string } | null>(null);
  const [viewer, setViewer] = useState<Summary | null>(null);
  const [sunnyResult, setSunnyResult] = useState<SunnyResult | null>(null);
  const [saveStates, setSaveStates] = useState<Record<Mode, SaveState>>({
    sketch: { state: "idle" }, pixel: { state: "idle" }, three: { state: "idle" },
  });
  // 信息区: a just-finished job's line, the prompts of jobs in flight, and
  // whether a sync has lasted long enough to be worth announcing.
  const [infoFlash, setInfoFlash] = useState<InfoItem | null>(null);
  const [aiTaskPrompt, setAiTaskPrompt] = useState("");
  const [videoTaskPrompt, setVideoTaskPrompt] = useState("");
  const [showSyncTask, setShowSyncTask] = useState(false);
  const [liveCapturing, setLiveCapturing] = useState(false);
  // 照片和涂画联动: one board-wide switch on the server, off by default,
  // shown only in 照片区. No popup: only the chosen layer changes,
  // just its old content is filed in the 临时文件夹.
  const [photoLink, setPhotoLinkState] = useState(false);
  const [photoLinkLayerId, setPhotoLinkLayerId] = useState<string | null>(null);
  const [photoLinkBusy, setPhotoLinkBusy] = useState(false);
  const [photoLinkMsg, setPhotoLinkMsg] = useState("");
  // AI图和涂画单向联动: AI图 → 涂画 only, one board-wide switch on the
  // server, off by default. No popup either: only the chosen layer
  // changes, whichever road the picture arrived by.
  const [aiLink, setAiLinkState] = useState(false);
  const [aiLinkLayerId, setAiLinkLayerId] = useState<string | null>(null);
  const [aiLinkBusy, setAiLinkBusy] = useState(false);
  const [aiLinkMsg, setAiLinkMsg] = useState("");

  const [sketch, setSketchState] = useState<SketchDoc>(() => emptySketch());
  const [sketchPast, setSketchPast] = useState<SketchDoc[]>([]);
  const [sketchFuture, setSketchFuture] = useState<SketchDoc[]>([]);
  const [sketchMeta, setSketchMetaState] = useState<Meta>({ id: null, title: "" });
  // Original pictures behind 底图 layers, by drawing id. The layer only
  // points at one; strokes and eraser marks live in the layer itself.
  const [sketchImages, setSketchImagesState] = useState<ReadonlyMap<number, HTMLImageElement>>(new Map());
  const [draft, setDraftState] = useState<Shape | null>(null);
  const [curvePts, setCurvePtsState] = useState<Pt[]>([]);
  const [textAt, setTextAt] = useState<Pt | null>(null);
  const [textValue, setTextValue] = useState("");
  // 抓取 outline and drag preview are this screen's editing state only.
  const [sketchSelection, setSketchSelectionState] = useState<SketchSelection | null>(null);
  const [sketchSelectKind, setSketchSelectKind] = useState<"rect" | "lasso">("rect");
  const [sketchSelectionMoving, setSketchSelectionMoving] = useState(false);
  const [sketchSelectionBusy, setSketchSelectionBusy] = useState("");
  const [sketchSelectionDraft, setSketchSelectionDraftState] = useState<Pt[] | null>(null);
  const [sketchMovePreview, setSketchMovePreviewState] = useState<{ dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const [pixel, setPixelState] = useState<PixelDoc>(() => emptyPixel(32));
  const [pixelPast, setPixelPast] = useState<PixelDoc[]>([]);
  const [pixelFuture, setPixelFuture] = useState<PixelDoc[]>([]);
  const [pixelMeta, setPixelMetaState] = useState<Meta>({ id: null, title: "" });
  const [view, setView] = useState<PixelView>({ scale: 1, x: 0, y: 0 });
  const [sketchView, setSketchView] = useState<PixelView>({ scale: 1, x: 0, y: 0 });
  // 多设备：this screen's id, and the last heartbeat's device list /
  // control choice / cloud versions.
  const [thisDeviceId] = useState(boardDeviceId);
  const [deviceState, setDeviceState] = useState<DeviceControl | null>(null);
  const [symmetry, setSymmetry] = useState<Symmetry>({ x: false, y: false });
  const [pixelPerfect, setPixelPerfect] = useState(true);
  const [onion, setOnion] = useState(true);
  const [ditherPattern, setDitherPattern] = useState<DitherPattern>("checker");

  const [three, setThreeState] = useState<ThreeDoc>(() => emptyThree());
  const [threePast, setThreePast] = useState<ThreeDoc[]>([]);
  const [threeFuture, setThreeFuture] = useState<ThreeDoc[]>([]);
  const [threeMeta, setThreeMetaState] = useState<Meta>({ id: null, title: "" });
  const [lineHeight, setLineHeight] = useState(1);
  const [blockChoice, setBlockChoice] = useState<BlockChoice>("grass");
  const [threeSymmetry, setThreeSymmetry] = useState(false);
  const [voxelRes, setVoxelRes] = useState(24);
  const [threeBusy, setThreeBusy] = useState("");
  const [selectedObject, setSelectedObject] = useState<string | null>(null);
  // 选取 is this screen's editing state only; the operation chosen after
  // it is the content commit that syncs and can be undone.
  const [threeSelection, setThreeSelection] = useState<ThreeSelection | null>(null);
  const [selectionMultiple, setSelectionMultiple] = useState(false);
  const [selectionMoving, setSelectionMoving] = useState(false);
  const [cameraReset, setCameraReset] = useState(0);
  // Tiny bottom-left readout: the point currently under the finger/mouse.
  // It is neither project content nor a saved device parameter.
  const [coordinate, setCoordinateState] = useState<{ mode: Mode; x: number; y: number; z?: number } | null>(null);
  const coordinateRef = useRef<typeof coordinate>(null);
  // The readout size is this screen's temporary display parameter: it
  // rides in board_devices.views with pan/zoom/camera, never in a work.
  const [coordinateFontSize, setCoordinateFontSize] = useState(10);
  const setCoordinate = (next: { mode: Mode; x: number; y: number; z?: number }) => {
    const old = coordinateRef.current;
    if (old?.mode === next.mode && old.x === next.x && old.y === next.y && old.z === next.z) return;
    coordinateRef.current = next;
    setCoordinateState(next);
  };

  // 清空并恢复默认 asks first, naming the exact size this screen would get.
  // Keyed by area, so a confirmation opened in 涂画 never follows the
  // user into another tab and offers to clear that one instead.
  const [resetConfirming, setResetConfirming] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  // Why keeping the old work failed, shown inside the dialog itself: the
  // canvas notice sits dimmed behind the backdrop, and the dialog stays
  // open so the same 确认 can simply be tried again.
  const [resetError, setResetError] = useState("");
  const [box, setBox] = useState({ w: 360, h: 420 });
  const [isLarge, setIsLarge] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(min-width: 768px) and (min-height: 560px)").matches,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The 初始化 confirmation is a dialog over whatever is on screen, so
  // Escape is the same as its 取消 — except while the old work is being
  // filed away, when neither choice can be taken back mid-step.
  useEffect(() => {
    if (!resetConfirming || resetBusy) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setResetConfirming(null);
      setResetError("");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetConfirming, resetBusy]);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const [exportFormat, setExportFormat] = useState<AnyFormat>("png");
  const [exportName, setExportName] = useState("");
  const [exportWhite, setExportWhite] = useState(true);
  const [exportPixelSize, setExportPixelSize] = useState<"original" | "large">("large");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState("");
  const [exportSizing, setExportSizing] = useState<"print" | "game">("print");
  const [exportMm, setExportMm] = useState(100);

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiStyle, setAiStyle] = useState<AiStyle>("illustration");
  const [aiSize, setAiSize] = useState<AiSize>("square");
  const [aiError, setAiError] = useState("");
  const [compareId, setCompareId] = useState<number | null>(null);
  const [convertSize, setConvertSize] = useState(32);
  const [videoPrompt, setVideoPrompt] = useState("");
  const [videoPromptOpen, setVideoPromptOpen] = useState(false);
  const [videoError, setVideoError] = useState("");
  const [videoJobId, setVideoJobId] = useState<number | null>(null);
  const [videoSource, setVideoSource] = useState<VideoSource>({ kind: "sketch", id: null });
  const [cameraVersion, setCameraVersion] = useState(0);
  const [retentionDays, setRetentionDays] = useState(7);

  const videoPageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<Mode>("sketch");
  const sketchRef = useRef<SketchDoc>(sketch);
  const pixelRef = useRef<PixelDoc>(pixel);
  const threeRef = useRef<ThreeDoc>(three);
  const sketchImagesRef = useRef<ReadonlyMap<number, HTMLImageElement>>(new Map());
  const sketchImagesLoadingRef = useRef<Set<number>>(new Set());
  // Pictures just put on the board: once one arrives, save again so the
  // thumbnail Sunny reads already shows it.
  const sketchImagesPendingSaveRef = useRef<Set<number>>(new Set());
  const metaRefs = useRef<Record<Mode, Meta>>({
    sketch: { id: null, title: "" }, pixel: { id: null, title: "" }, three: { id: null, title: "" },
  });
  const draftRef = useRef<Shape | null>(null);
  const sketchSelectionRef = useRef<SketchSelection | null>(null);
  const sketchSelectionDraftRef = useRef<Pt[] | null>(null);
  const sketchMovePreviewRef = useRef<{ dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null>(null);
  const sketchSelectionDragRef = useRef<{ kind: "rect" | "lasso" | "move"; start: Pt } | null>(null);
  const strokeRef = useRef<{ before: PixelDoc; last: Cell; start: Cell; points: Cell[]; tool: PixelTool } | null>(null);
  const panRef = useRef<{ at: Pt; view: PixelView } | null>(null);
  const canvasPointersRef = useRef(new Map<number, Pt>());
  const pinchRef = useRef<{ d: number; mid: Pt } | null>(null);
  const dragStart = useRef<Pt | null>(null);
  const screenshotRef = useRef<(() => string) | null>(null);
  const restoredRef = useRef(false);
  // One serial sync queue for everything that changes server state, so
  // requests can never land out of order and undo a newer operation.
  const syncChain = useRef<Promise<unknown>>(Promise.resolve());
  const thumbChain = useRef<Promise<unknown>>(Promise.resolve());
  const autosaveTokens = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const autosaveVersions = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const autosaveTimers = useRef<Partial<Record<Mode, ReturnType<typeof setTimeout>>>>({});
  const autosaveDirty = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const autosaveRetries = useRef<Record<Mode, number>>({ sketch: 0, pixel: 0, three: 0 });
  const boardPendingRef = useRef<Parameters<typeof api.updateBoardState>[0] | null>(null);
  const boardQueuedRef = useRef(false);
  const aiDirtyRef = useRef(false);
  const aiPendingRef = useRef<{ prompt: string; style: AiStyle; size: AiSize } | null>(null);
  const aiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videoDirtyRef = useRef(false);
  const videoPendingRef = useRef<{ prompt: string; source: VideoSource } | null>(null);
  const videoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const curvePtsRef = useRef<Pt[]>([]);
  const cameraRef = useRef<BoardCamera>({ yaw: 0.75, pitch: 0.58, distance: 34, tx: 0, ty: 3, tz: 0 });
  // Cross-device sync bookkeeping: the cloud version this screen already
  // holds per mode, writes in flight, a finger currently down, and modes
  // whose undo stack just arrived from another screen (never echo it back
  // over the newer stack the editing screen is about to save).
  const syncedRef = useRef<Record<Mode, { id: number | null; updatedAt: string | null }>>({
    sketch: { id: null, updatedAt: null }, pixel: { id: null, updatedAt: null }, three: { id: null, updatedAt: null },
  });
  const autosaveInFlightRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const remoteSyncingRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const historyFromRemoteRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const pointerDownRef = useRef(0);
  const lastInteractionRef = useRef(Date.now());
  const sheetRef = useRef<typeof sheet>(null);
  sheetRef.current = sheet;
  const deviceStateRef = useRef<DeviceControl | null>(null);
  deviceStateRef.current = deviceState;
  const heartbeatRef = useRef<() => Promise<void>>(async () => undefined);
  const heartbeatBusyRef = useRef(false);
  // The first heartbeat asks for this device's kept temporary view
  // instead of overwriting it with defaults.
  const viewsSettledRef = useRef(false);
  const seenSunnyRef = useRef<Set<number> | null>(null);
  // When the user last tapped a tab themselves. A Sunny version that
  // lands after that must not drag them away from where they chose to be.
  const lastManualTabAtRef = useRef(0);
  // Undo history lives on the server now; these only track the sync of it.
  // Not ready until the board restore has said what each mode opened with,
  // so an empty first render can never overwrite a saved stack.
  const historyReadyRef = useRef<Record<Mode, boolean>>({ sketch: false, pixel: false, three: false });
  const historyPayloadRef = useRef<Record<Mode, SavedHistory>>({
    sketch: { past: [], future: [] }, pixel: { past: [], future: [] }, three: { past: [], future: [] },
  });
  const historyTimers = useRef<Partial<Record<Mode, ReturnType<typeof setTimeout>>>>({});
  const pendingVideoInfoRef = useRef<Map<number, string>>(new Map());
  const photoLinkRef = useRef(false);
  const photoLinkBusyRef = useRef(false);
  const aiLinkRef = useRef(false);
  const aiLinkBusyRef = useRef(false);
  // Generation and history picks hand their picture to the transfer
  // defined with the sketch helpers below, without a render-order knot.
  const aiToSketchRef = useRef<(transfer: AiSketchTransfer) => void>(() => undefined);
  // The current photo version this screen last saw, so a linked photo
  // edited in place can have its 底图 picture read fresh.
  const photoSeenRef = useRef("");

  const setMode = (next: Mode) => { modeRef.current = next; setModeState(next); };
  const setPhotoLink = (next: boolean) => { photoLinkRef.current = next; setPhotoLinkState(next); };
  /** Every photo operation that can link returns the same result. The
   *  linkage has already run (only the replaced layer filed, if any);
   *  this only shows what happened and refreshes the lists. */
  const handlePhotoLinkResult = (link: PhotoLinkResult) => {
    if (link.message) setPhotoLinkMsg(link.message);
    if (link.changed) {
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
    }
  };
  const setAiLink = (next: boolean) => { aiLinkRef.current = next; setAiLinkState(next); };
  const setSketch = (next: SketchDoc) => { const synced = syncSketch(next); sketchRef.current = synced; setSketchState(synced); };
  const setPixel = (next: PixelDoc) => { pixelRef.current = next; setPixelState(next); };
  const setThree = (next: ThreeDoc) => { threeRef.current = next; setThreeState(next); };
  const setDraft = (next: Shape | null) => { draftRef.current = next; setDraftState(next); };
  const setSketchSelection = (next: SketchSelection | null) => { sketchSelectionRef.current = next; setSketchSelectionState(next); };
  const setSketchSelectionDraft = (next: Pt[] | null) => { sketchSelectionDraftRef.current = next; setSketchSelectionDraftState(next); };
  const setSketchMovePreview = (next: { dx: number; dy: number; image: HTMLCanvasElement; x: number; y: number; opacity: number } | null) => { sketchMovePreviewRef.current = next; setSketchMovePreviewState(next); };
  const clearSketchSelection = () => {
    setSketchSelection(null);
    setSketchSelectionDraft(null);
    setSketchMovePreview(null);
    setSketchSelectionMoving(false);
    sketchSelectionDragRef.current = null;
  };
  const setCurvePts = (next: Pt[]) => { curvePtsRef.current = next; setCurvePtsState(next); };
  const setMeta = (m: Mode, next: Meta) => {
    metaRefs.current[m] = next;
    if (m === "sketch") setSketchMetaState(next);
    else if (m === "pixel") setPixelMetaState(next);
    else setThreeMetaState(next);
  };

  const drawings = useQuery({
    queryKey: ["drawings"],
    queryFn: () => api.listDrawings({}),
    ...SYNC_QUERY,
    refetchInterval: (q) =>
      q.state.data?.drawings.some((d) => d.video?.status === "pending") ? 2000 : 5000,
  });
  const board = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoardState({}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const ai = useQuery({ queryKey: ["ai"], queryFn: () => api.getAiState({}), ...SYNC_QUERY, refetchInterval: 5000 });
  const videoState = useQuery({ queryKey: ["video"], queryFn: () => api.getVideoState({}), ...SYNC_QUERY, refetchInterval: 4000 });
  const photoState = useQuery({ queryKey: ["photo"], queryFn: () => api.getPhotoState({}), ...SYNC_QUERY, refetchInterval: 4000 });
  const audioState = useQuery({ queryKey: ["audio"], queryFn: () => api.getAudioState({}), ...SYNC_QUERY, refetchInterval: 4000 });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["drawings"] });
  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = syncChain.current.then(task, task);
    syncChain.current = run.catch(() => undefined);
    return run;
  };
  // Board patches (mode, open drawing, settings) merge latest-wins and go
  // through the same queue as autosaves; a failure retries without ever
  // overwriting a newer patch.
  const rememberBoard = (patch: Parameters<typeof api.updateBoardState>[0]) => {
    boardPendingRef.current = { ...boardPendingRef.current, ...patch };
    if (boardQueuedRef.current) return;
    boardQueuedRef.current = true;
    void enqueue(async () => {
      boardQueuedRef.current = false;
      const pending = boardPendingRef.current;
      if (!pending) return;
      boardPendingRef.current = null;
      try {
        await api.updateBoardState(pending);
      } catch {
        boardPendingRef.current = { ...pending, ...(boardPendingRef.current ?? {}) };
        setTimeout(() => rememberBoard({}), 900);
      }
    });
  };

  // ---- autosave: every stroke lands in the space data, debounced ----
  const documentFor = (m: Mode) =>
    m === "sketch"
      ? JSON.stringify({ ...syncSketch(sketchRef.current), curvePts: curvePtsRef.current })
      : m === "pixel"
        ? JSON.stringify(pixelRef.current)
        : JSON.stringify(threeRef.current);
  const pngFor = (m: Mode) => {
    if (m === "three") return screenshotRef.current?.().split(",")[1] ?? "";
    return canvasToPngBase64(
      m === "sketch"
        ? sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current })
        : pixelExportCanvas(pixelRef.current),
    );
  };
  /** A small preview for filing old work away: a full photo-backed sheet
   *  as PNG can be several megabytes and must never block the save. */
  const previewFor = (m: Mode) => {
    if (m === "three") {
      const png = pngFor(m);
      return png.length <= 1_500_000 ? png : "";
    }
    const full = m === "sketch"
      ? sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current })
      : pixelExportCanvas(pixelRef.current);
    const scale = Math.min(1, 512 / Math.max(full.width, full.height));
    if (scale >= 1) return canvasToPngBase64(full);
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(full.width * scale));
    small.height = Math.max(1, Math.round(full.height * scale));
    small.getContext("2d")?.drawImage(full, 0, 0, small.width, small.height);
    return canvasToPngBase64(small);
  };
  const modeEmpty = (m: Mode) =>
    m === "sketch"
      ? sketchIsEmpty(sketchRef.current)
      : m === "pixel"
        ? pixelRef.current.frames.every((f) => f.layers.every((l) => l.cells.every((c) => !c)))
        : threeRef.current.voxels.length === 0 && threeRef.current.objects.length === 0 && threeRef.current.lines.length === 0 && !threeRef.current.model && !threeRef.current.smooth;

  // Every operation that changes a document marks it dirty and bumps its
  // version. The queue sends only the latest state (strokes never pile up),
  // an empty board saves like any other, failures retry, and "已自动保存"
  // shows only after the server confirms the newest version.
  const queueThumbnail = (m: Mode, version: number, id: number, captured = "") => {
    thumbChain.current = thumbChain.current.then(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (autosaveVersions.current[m] !== version || autosaveDirty.current[m]) return;
        const pngBase64 = captured || pngFor(m);
        if (!pngBase64) return;
        try {
          await api.updateThumbnail({ id, pngBase64 });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 900));
        }
      }
    }).catch(() => undefined);
  };
  const queueAutosave = (m: Mode, delay: number) => {
    const timer = autosaveTimers.current[m];
    if (timer) clearTimeout(timer);
    autosaveTimers.current[m] = setTimeout(() => void enqueue(() => flushAutosave(m)), delay);
  };
  /** Another screen saved the same work a moment earlier and this save
   *  landed on top of it: the server rescued that version, and it goes
   *  on top of the undo stack here too, so 撤销 shows it instead of it
   *  being silently gone. */
  const keepRescued = (m: Mode, document: string | null) => {
    if (!document) return;
    try {
      const doc = JSON.parse(document) as Record<string, unknown>;
      if (m === "sketch" && doc.kind === "sketch") setSketchPast((p) => [...p.slice(-79), normalizeSketchDoc(doc)]);
      else if (m === "pixel" && doc.kind === "pixel") setPixelPast((p) => [...p.slice(-79), normalizePixelDoc(doc as { size: number; cells: (string | null)[] })]);
      else if (m === "three" && doc.kind === "three") setThreePast((p) => [...p.slice(-79), normalizeThreeDoc(doc as Partial<ThreeDoc>)]);
      else return;
      setNotice("另一台设备刚也改了这幅，以最新保存的为准；它那一版留在撤销里，点撤销能看到");
    } catch { /* the server kept it in the history either way */ }
  };
  const flushAutosave = async (m: Mode): Promise<void> => {
    if (!autosaveDirty.current[m]) return;
    autosaveDirty.current[m] = false;
    const version = autosaveVersions.current[m];
    const token = autosaveTokens.current[m];
    // 3D can only be photographed while it is on screen, so grab it now.
    const captured = m === "three" ? pngFor(m) : "";
    autosaveInFlightRef.current[m] = true;
    try {
      const saved = await api.autosaveDrawing({
        id: metaRefs.current[m].id,
        mode: m,
        title: metaRefs.current[m].title || defaultTitle(m),
        document: documentFor(m),
        pngBase64: "",
        baseUpdatedAt: syncedRef.current[m].id === metaRefs.current[m].id ? syncedRef.current[m].updatedAt : null,
      });
      autosaveRetries.current[m] = 0;
      if (autosaveTokens.current[m] !== token) return;
      syncedRef.current[m] = { id: saved.id, updatedAt: saved.saved_at };
      keepRescued(m, saved.rescued_document);
      setMeta(m, { id: saved.id, title: saved.title });
      setSaveStates((st) => ({
        ...st,
        [m]: autosaveDirty.current[m]
          ? { state: "saving" as const, at: st[m].at }
          : { state: "saved" as const, at: saved.saved_at },
      }));
      queueThumbnail(m, version, saved.id, captured);
    } catch {
      if (autosaveTokens.current[m] !== token) return;
      autosaveDirty.current[m] = true;
      autosaveRetries.current[m] = Math.min(5, autosaveRetries.current[m] + 1);
      setSaveStates((st) => ({ ...st, [m]: { state: "error" as const, at: st[m].at } }));
      queueAutosave(m, 600 * autosaveRetries.current[m]);
    } finally {
      autosaveInFlightRef.current[m] = false;
    }
  };
  const scheduleAutosave = (m: Mode, delay = 120) => {
    autosaveVersions.current[m] += 1;
    autosaveDirty.current[m] = true;
    setSaveStates((st) => ({ ...st, [m]: { state: "saving" as const, at: st[m].at } }));
    queueAutosave(m, delay);
  };
  const runAutosave = (m: Mode): Promise<void> => {
    const timer = autosaveTimers.current[m];
    if (timer) clearTimeout(timer);
    return enqueue(() => flushAutosave(m));
  };
  const flushAllAutosaves = async () => {
    for (const m of ["sketch", "pixel", "three"] as Mode[]) await flushAutosave(m);
  };

  const commitSketch = (next: SketchDoc) => {
    setSketchPast((p) => [...p.slice(-79), sketchRef.current]);
    setSketchFuture([]);
    setSketch(next);
    scheduleAutosave("sketch");
  };
  /** Selection and opacity save like everything else, but are not undo steps. */
  const changeSketch = (next: SketchDoc) => {
    setSketch(next);
    scheduleAutosave("sketch");
  };
  const mapSketchLayer = (doc: SketchDoc, id: string, fn: (layer: SketchLayer) => SketchLayer): SketchDoc => ({
    ...doc,
    layers: doc.layers.map((l) => (l.id === id ? fn(l) : l)),
  });
  /** Every pen, shape, text and eraser mark lands in the current layer only. */
  const addSketchShape = (shape: Shape) => {
    const doc = sketchRef.current;
    const seq = Math.max(0, ...doc.layers.flatMap((l) => l.shapes.map((x) => x.seq ?? 0))) + 1;
    commitSketch(mapSketchLayer(doc, doc.currentLayer, (l) => ({
      ...l, visible: true, shapes: [...l.shapes, { ...shape, seq }],
    })));
  };
  const uniqueLayerName = (names: string[], base = "图层") => {
    if (base !== "图层" && !names.includes(base)) return base;
    for (let n = base === "图层" ? 1 : 2; ; n++) {
      const name = `${base} ${n}`;
      if (!names.includes(name)) return name;
    }
  };
  const commitPixel = (next: PixelDoc, before = pixelRef.current) => {
    setPixelPast((p) => [...p.slice(-79), before]);
    setPixelFuture([]);
    setPixel(next);
    scheduleAutosave("pixel");
  };
  const commitThree = (next: ThreeDoc, opts: { linked?: boolean } = {}) => {
    // 联动: remember which side the last edit left out of date, instead of
    // recomputing a mesh on every block tap. A linked board applies it when
    // the other tab is opened (or the switch is turned back on); an unlinked
    // board keeps both sides exactly as they are. Objects and lines need no
    // pending mark: linked they show on both sides, unlinked only in 3D.
    const cur = threeRef.current;
    let settled = next;
    if (opts.linked !== false) {
      if (next.voxels !== cur.voxels && next.smooth === cur.smooth) settled = { ...next, syncPending: "smooth" };
      else if (next.model !== cur.model && next.voxels === cur.voxels && next.model && (next.voxelsFromModel || !next.voxels.length)) {
        settled = { ...next, syncPending: "voxels" };
      } else if (next.smooth !== cur.smooth && next.voxels === cur.voxels) settled = { ...next, syncPending: null };
    }
    setThreePast((p) => [...p.slice(-79), threeRef.current]);
    setThreeFuture([]);
    setThree(settled);
    scheduleAutosave("three");
  };

  const historyDocs = <T,>(list: string[] | undefined, make: (doc: Record<string, unknown>) => T | null): T[] =>
    (list ?? []).flatMap((entry) => {
      try {
        const v = make(JSON.parse(entry) as Record<string, unknown>);
        return v ? [v] : [];
      } catch { return []; }
    });

  // `remote` is another screen's edit arriving by sync: the content is
  // replaced whole, but this screen keeps its tab, its pan/zoom, the layer
  // or frame it was looking at and (for 3D) whether it shows blocks or the
  // smooth thing — those were never the other screen's to move.
  const applyDrawing = (drawing: FullDrawing, opts: { keepHistory?: boolean; activate?: boolean; history?: SavedHistory; remote?: boolean } = {}): Mode | null => {
    try {
      const doc = JSON.parse(drawing.document) as Record<string, unknown>;
      if (doc.kind === "pixel") {
        if (opts.keepHistory) setPixelPast((p) => [...p.slice(-79), pixelRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "pixel" ? normalizePixelDoc(d as { size: number; cells: (string | null)[] }) : null;
          setPixelPast(historyDocs(opts.history?.past, make));
          setPixelFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.pixel = true;
        let next = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
        if (opts.remote) {
          historyFromRemoteRef.current.pixel = true;
          const frameId = pixelRef.current.frames[pixelRef.current.frameIndex]?.id;
          const layerId = pixelRef.current.frames[pixelRef.current.frameIndex]?.layers[pixelRef.current.layerIndex]?.id;
          const fi = next.frames.findIndex((f) => f.id === frameId);
          if (fi >= 0) {
            const li = next.frames[fi]?.layers.findIndex((l) => l.id === layerId) ?? -1;
            next = syncPixel({ ...next, frameIndex: fi, layerIndex: li >= 0 ? li : next.layerIndex });
          }
        }
        setPixel(next);
        syncedRef.current.pixel = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("pixel", { id: drawing.id, title: drawing.title });
        if (!opts.remote && opts.activate !== false) setView({ scale: 1, x: 0, y: 0 });
        if (opts.activate !== false) setMode("pixel");
        return "pixel";
      }
      if (doc.kind === "three") {
        if (opts.keepHistory) setThreePast((p) => [...p.slice(-79), threeRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "three" ? normalizeThreeDoc(d as Partial<ThreeDoc>) : null;
          setThreePast(historyDocs(opts.history?.past, make));
          setThreeFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.three = true;
        const next = normalizeThreeDoc(doc as Partial<ThreeDoc>);
        if (opts.remote) historyFromRemoteRef.current.three = true;
        setThree(opts.remote ? { ...next, view: threeRef.current.view } : next);
        syncedRef.current.three = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("three", { id: drawing.id, title: drawing.title });
        if (!opts.remote) setSelectedObject(null);
        if (opts.activate !== false) setMode("three");
        return "three";
      }
      if (doc.kind === "sketch" && (Array.isArray(doc.shapes) || Array.isArray(doc.layers))) {
        if (opts.keepHistory) setSketchPast((p) => [...p.slice(-79), sketchRef.current]);
        else {
          const make = (d: Record<string, unknown>) => d.kind === "sketch" ? normalizeSketchDoc(d) : null;
          setSketchPast(historyDocs(opts.history?.past, make));
          setSketchFuture(historyDocs(opts.history?.future, make));
        }
        historyReadyRef.current.sketch = true;
        // Old flat sketches migrate here: 底图 underneath, strokes above.
        const next = normalizeSketchDoc(doc);
        if (opts.remote) {
          historyFromRemoteRef.current.sketch = true;
          if (next.layers.some((l) => l.id === sketchRef.current.currentLayer)) {
            next.currentLayer = sketchRef.current.currentLayer;
          }
        }
        setSketch(next);
        // The sheet may have changed size under this screen (扩充, or
        // another device's 清空并恢复默认): keep this screen's own zoom, but
        // never leave it staring at where the old paper used to be.
        setSketchView((v) => clampView(v, next.width, next.height));
        syncedRef.current.sketch = { id: drawing.id, updatedAt: drawing.updated_at };
        setMeta("sketch", { id: drawing.id, title: drawing.title });
        if (!opts.remote) setCurvePts(Array.isArray(doc.curvePts) ? (doc.curvePts as Pt[]).slice(0, 2) : []);
        if (opts.activate !== false) setMode("sketch");
        return "sketch";
      }
      return null;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (restoredRef.current || !board.data) return;
    restoredRef.current = true;
    const data = board.data;
    (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
      const drawing = data[m];
      if (drawing && applyDrawing(drawing, { activate: false, history: data.histories[m] })) {
        setSaveStates((s) => ({ ...s, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      } else historyReadyRef.current[m] = true;
    });
    // This screen returns to its own last area (照片区/AI图 included);
    // the shared active_mode is only the fallback for a first open.
    const lastArea = readLastArea();
    setMode(lastArea.mode ?? data.active_mode);
    if (lastArea.sheet) setSheet(lastArea.sheet);
    setRetentionDays(data.retention_days);
    setPhotoLink(data.photo_link);
    setAiLink(data.ai_link);
    setPhotoLinkLayerId(data.photo_link_layer_id);
    setAiLinkLayerId(data.ai_link_layer_id);
    try {
      const st = JSON.parse(data.settings || "{}") as Record<string, unknown>;
      const pick = <T,>(v: unknown, allowed: T[], fn: (v: T) => void) => {
        if (allowed.includes(v as T)) fn(v as T);
      };
      pick(st.sketchTool, SKETCH_TOOLS.map((t) => t.id), setSketchTool);
      pick(st.pixelTool, [...PIXEL_TOOLS.map((t) => t.id), "dither", "replace"] as PixelTool[], setPixelTool);
      pick(st.threeTool, THREE_TOOLS.map((t) => t.id), setThreeTool);
      if (typeof st.color === "string" && /^#[0-9a-f]{6}$/i.test(st.color)) setColor(st.color);
      pick(st.width, WIDTHS.map((w) => w.v), setWidth);
      if (typeof st.filled === "boolean") setFilled(st.filled);
      if (typeof st.pixelPerfect === "boolean") setPixelPerfect(st.pixelPerfect);
      if (typeof st.onion === "boolean") setOnion(st.onion);
      const sym = st.symmetry as { x?: unknown; y?: unknown } | undefined;
      if (sym) setSymmetry({ x: sym.x === true, y: sym.y === true });
      pick(st.ditherPattern, ["dots", "checker", "dense"] as DitherPattern[], setDitherPattern);
      if (typeof st.lineHeight === "number") setLineHeight(Math.min(MAX_SPACE, Math.max(0, st.lineHeight)));
      pick(st.blockChoice, [...BLOCKS.map((b) => b.id), "color"] as BlockChoice[], setBlockChoice);
      if (typeof st.threeSymmetry === "boolean") setThreeSymmetry(st.threeSymmetry);
      pick(st.voxelRes, [16, 24, 32], setVoxelRes);
      // Pan/zoom and the camera are temporary per-device parameters on
      // the server, not shared settings; old shared copies are ignored.
      if (typeof st.selectedObject === "string") setSelectedObject(st.selectedObject);
      const common = st.commonTools as Partial<Record<CommonArea, unknown>> | undefined;
      if (common) {
        const allowed: Record<CommonArea, string[]> = {
          sketch: [...SKETCH_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.sketch], pixel: [...PIXEL_TOOLS.map((t) => t.id), "dither", "replace", ...COMMON_FUNCTION_IDS.pixel],
          pixel3d: [...PIXEL3D_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.pixel3d], smooth3d: [...SMOOTH3D_TOOLS.map((t) => t.id), ...COMMON_FUNCTION_IDS.smooth3d],
        };
        setCommonTools((old) => {
          const next = { ...old };
          (Object.keys(allowed) as CommonArea[]).forEach((area) => {
            const raw = common[area];
            if (!Array.isArray(raw)) return;
            const picked = [...new Set(raw.filter((v): v is string => typeof v === "string" && allowed[area].includes(v)))];
            if (picked.length) next[area] = picked;
          });
          return next;
        });
      }
    } catch { /* settings are a convenience; the drawings above are the real state */ }
    setBoardLoaded(true);
    // Restore runs once, from the first board response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board.data]);

  useEffect(() => {
    if (board.isError && !restoredRef.current) {
      restoredRef.current = true;
      historyReadyRef.current = { sketch: true, pixel: true, three: true };
      setBoardLoaded(true);
      setNotice("草稿没拿出来，先画着，自动保存会再试");
    }
  }, [board.isError]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // Tools, colour and symmetry sync; pan/zoom and the 3D camera do not —
  // they are this screen's own view of the one shared project.
  useEffect(() => {
    if (!boardLoaded) return;
    const t = setTimeout(() => {
      rememberBoard({
        settings: JSON.stringify({
          sketchTool, pixelTool, threeTool, color, width, filled, symmetry, pixelPerfect,
          onion, ditherPattern, lineHeight, blockChoice, threeSymmetry, voxelRes, selectedObject, commonTools,
        }),
      });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardLoaded, sketchTool, pixelTool, threeTool, color, width, filled, symmetry,
    pixelPerfect, onion, ditherPattern, lineHeight, blockChoice, threeSymmetry, voxelRes, selectedObject, commonTools]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [isLarge, sheet]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px) and (min-height: 560px)");
    const update = () => setIsLarge(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // Fetch the original picture behind each 底图 layer once and keep it cached;
  // layers can be reordered, hidden and erased without refetching anything.
  // The one exception is a linked photo edited in place while 联动 is on:
  // its id stays the same, so the picture is read fresh (no-store, the
  // blob key does not change) instead of the sketch keeping the old one
  // until a reopen — which is how the hidden linkage used to behave.
  const loadSketchImage = (id: number, fresh = false) => {
    if (sketchImagesLoadingRef.current.has(id)) return;
    sketchImagesLoadingRef.current.add(id);
    void api.getDrawing({ id }).then(async ({ drawing }) => {
      if (!drawing?.imageUrl) {
        sketchImagesLoadingRef.current.delete(id);
        return;
      }
      const src = fresh
        ? await fetch(drawing.imageUrl, { cache: "no-store" })
          .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("photo"))))
          .then((b) => URL.createObjectURL(b))
          .catch(() => drawing.imageUrl ?? "")
        : drawing.imageUrl;
      const img = new Image();
      img.onload = () => {
        sketchImagesLoadingRef.current.delete(id);
        const next = new Map(sketchImagesRef.current);
        next.set(id, img);
        sketchImagesRef.current = next;
        setSketchImagesState(next);
        if (sketchImagesPendingSaveRef.current.delete(id)) scheduleAutosave("sketch");
        else if (metaRefs.current.sketch.id != null && sketchRef.current.layers.some((l) => l.image?.drawingId === id)) {
          // A picture that arrived by linkage or sync: the preview in
          // 素材管理 should show the sketch as it now is, without writing
          // the document back over anybody's newer stroke.
          queueThumbnail("sketch", autosaveVersions.current.sketch, metaRefs.current.sketch.id);
        }
      };
      img.onerror = () => sketchImagesLoadingRef.current.delete(id);
      img.src = src;
    }).catch(() => sketchImagesLoadingRef.current.delete(id));
  };
  const sketchImageKey = sketch.layers.flatMap((l) => (l.image ? [l.image.drawingId] : [])).join(",");
  useEffect(() => {
    sketchImageKey.split(",").filter(Boolean).map(Number).forEach((id) => {
      if (!sketchImagesRef.current.has(id)) loadSketchImage(id);
    });
    // loadSketchImage is stable enough for this cache fill.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchImageKey]);
  const currentPhotoId = photoState.data?.current?.id ?? null;
  const currentPhotoAt = photoState.data?.current?.updated_at ?? "";
  useEffect(() => {
    if (currentPhotoId == null) return;
    const key = `${currentPhotoId}:${currentPhotoAt}`;
    if (photoSeenRef.current === key) return;
    const first = !photoSeenRef.current;
    photoSeenRef.current = key;
    if (first || !photoLinkRef.current) return;
    if (sketchRef.current.layers.some((l) => l.image?.drawingId === currentPhotoId)) {
      loadSketchImage(currentPhotoId, true);
    }
    // loadSketchImage reads the refs, not this render's state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPhotoId, currentPhotoAt]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !boardLoaded) return;
    if (mode === "sketch") {
      const pts = sketchSelectionDraft
        ?? (sketchSelection ? sketchSelection.pts.map((p) => ({ x: p.x + (sketchMovePreview?.dx ?? 0), y: p.y + (sketchMovePreview?.dy ?? 0) })) : null);
      paintSketch(canvas, sketch, curvePts, sketchImages, draft, sketchView, pts ? {
        pts,
        image: sketchMovePreview?.image,
        x: sketchMovePreview ? sketchMovePreview.x + sketchMovePreview.dx : undefined,
        y: sketchMovePreview ? sketchMovePreview.y + sketchMovePreview.dy : undefined,
        opacity: sketchMovePreview?.opacity,
      } : null);
    }
    else if (mode === "pixel") paintPixel(canvas, pixel, view, onion);
    // sheet: coming back from 照片区 etc. remounts the canvas, and with
    // nothing else changed it must still be painted (a linked photo
    // otherwise only showed after a reopen).
  }, [mode, sheet, sketch, draft, curvePts, pixel, view, sketchView, box, sketchImages, onion, boardLoaded, sketchSelection, sketchSelectionDraft, sketchMovePreview]);

  useEffect(() => {
    if (sketchTool !== "select" || (sketchSelection && sketchSelection.layerId !== sketch.currentLayer)) clearSketchSelection();
    // clearSketchSelection only resets local editing state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchTool, sketch.currentLayer, sketchSelection?.layerId]);

  // Sunny can rewrite the prompt from chat; pick it up unless the user is typing.
  useEffect(() => {
    if (!ai.data) return;
    if (!aiLinkBusyRef.current) {
      setAiLink(ai.data.ai_link);
      setAiLinkLayerId(ai.data.ai_link_layer_id);
    }
    if (aiDirtyRef.current) return;
    setAiPrompt(ai.data.prompt);
    if (["pixel", "product", "three", "illustration"].includes(ai.data.style)) setAiStyle(ai.data.style as AiStyle);
    if (["square", "portrait", "landscape"].includes(ai.data.size)) setAiSize(ai.data.size as AiSize);
  }, [ai.data]);

  useEffect(() => {
    if (!videoState.data || videoDirtyRef.current) return;
    setVideoPrompt(videoState.data.prompt);
    const kind = videoState.data.source_kind;
    if (["sketch", "pixel", "three", "ai", "drawing"].includes(kind)) {
      setVideoSource({ kind: kind as VideoSourceKind, id: videoState.data.source_id });
    }
  }, [videoState.data]);

  // Undo stacks sync to the server a beat after they change (through the
  // same serial queue as autosaves, so a brand-new drawing has its id by
  // then). Newest 40 steps, byte-capped — the in-page stack stays deeper.
  const syncHistory = (m: Mode, past: unknown[], future: unknown[]) => {
    if (!historyReadyRef.current[m]) return;
    // A stack that just arrived from another screen is not echoed back:
    // the editing screen saves its own newest stack a beat later, and an
    // echo of the slightly older copy could land on top of it.
    if (historyFromRemoteRef.current[m]) { historyFromRemoteRef.current[m] = false; return; }
    const p = past.slice(-40).map((d) => JSON.stringify(d));
    const f = future.slice(0, 40).map((d) => JSON.stringify(d));
    const total = () => p.reduce((a, s) => a + s.length, 0) + f.reduce((a, s) => a + s.length, 0);
    while (total() > 1_500_000 && p.length > 1) p.shift();
    while (total() > 1_500_000 && f.length > 0) f.pop();
    historyPayloadRef.current[m] = { past: p, future: f };
    const queue = (delay: number) => {
      const timer = historyTimers.current[m];
      if (timer) clearTimeout(timer);
      historyTimers.current[m] = setTimeout(() => void enqueue(async () => {
        const id = metaRefs.current[m].id;
        if (id == null) return; // the id arriving re-runs the effect
        try {
          await api.saveUndoHistory({ id, ...historyPayloadRef.current[m] });
        } catch {
          queue(2500);
        }
      }), delay);
    };
    queue(200);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("sketch", sketchPast, sketchFuture), [sketchPast, sketchFuture, sketchMeta.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("pixel", pixelPast, pixelFuture), [pixelPast, pixelFuture, pixelMeta.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => syncHistory("three", threePast, threeFuture), [threePast, threeFuture, threeMeta.id]);

  /** A sketch with no saved stack (drawn before v1.7, Sunny write-back, or
   *  the stack already walked to its bottom) still undoes stroke by stroke:
   *  the strokes themselves are the record. Newest `seq` first across the
   *  visible layers; seq-less old work peels the current layer's last
   *  stroke, then the topmost visible layer's. Hidden layers are left
   *  alone, so an undo always changes something you can see. */
  const peelSketch = (doc: SketchDoc): SketchDoc | null => {
    const visible = doc.layers.filter((l) => l.visible && l.shapes.length);
    if (!visible.length) return null;
    let best: { layerId: string; index: number; seq: number } | null = null;
    visible.forEach((l) => l.shapes.forEach((shape, index) => {
      if (typeof shape.seq === "number" && (!best || shape.seq > best.seq)) {
        best = { layerId: l.id, index, seq: shape.seq };
      }
    }));
    const target = best
      ?? (() => {
        const layer = visible.find((l) => l.id === doc.currentLayer) ?? visible[visible.length - 1];
        return layer ? { layerId: layer.id, index: layer.shapes.length - 1, seq: 0 } : null;
      })();
    if (!target) return null;
    return mapSketchLayer(doc, target.layerId, (l) => ({
      ...l, shapes: l.shapes.filter((_, i) => i !== target.index),
    }));
  };

  const undo = () => {
    if (mode === "sketch") {
      const prev = sketchPast[sketchPast.length - 1] ?? peelSketch(sketchRef.current);
      if (!prev) return;
      if (sketchPast.length) setSketchPast(sketchPast.slice(0, -1));
      setSketchFuture((f) => [sketchRef.current, ...f]);
      setSketch(prev);
      setCurvePts([]);
    } else if (mode === "pixel") {
      const prev = pixelPast[pixelPast.length - 1];
      if (!prev) return;
      setPixelPast(pixelPast.slice(0, -1));
      setPixelFuture((f) => [pixelRef.current, ...f]);
      setPixel(prev);
    } else {
      const prev = threePast[threePast.length - 1];
      if (!prev) return;
      setThreePast(threePast.slice(0, -1));
      setThreeFuture((f) => [threeRef.current, ...f]);
      // Undoing a stroke never flips the 联动 switch itself.
      setThree({ ...prev, syncViews: threeRef.current.syncViews });
    }
    scheduleAutosave(mode);
  };
  const redo = () => {
    if (mode === "sketch") {
      const next = sketchFuture[0];
      if (!next) return;
      setSketchFuture(sketchFuture.slice(1));
      setSketchPast((p) => [...p, sketchRef.current]);
      setSketch(next);
    } else if (mode === "pixel") {
      const next = pixelFuture[0];
      if (!next) return;
      setPixelFuture(pixelFuture.slice(1));
      setPixelPast((p) => [...p, pixelRef.current]);
      setPixel(next);
    } else {
      const next = threeFuture[0];
      if (!next) return;
      setThreeFuture(threeFuture.slice(1));
      setThreePast((p) => [...p, threeRef.current]);
      setThree({ ...next, syncViews: threeRef.current.syncViews });
    }
    scheduleAutosave(mode);
  };

  const isEmpty = modeEmpty(mode);
  const meta = mode === "sketch" ? sketchMeta : mode === "pixel" ? pixelMeta : threeMeta;
  const switchMode = (next: Mode) => {
    setMode(next);
    rememberBoard({ activeMode: next });
  };


  // ---- 涂画抓取: outline first, operation second ----
  // The outline is local. A grab uploads the real transparent pixels of
  // the current layer as an image work, then one ordinary sketch commit
  // inserts it directly above its source (with a cut in the source for
  // move/recolour), so undo, autosave and every device see the same edit.
  const nextSketchSeq = (doc: SketchDoc) => Math.max(0, ...doc.layers.flatMap((l) => l.shapes.map((x) => x.seq ?? 0))) + 1;
  const cacheSketchImage = async (id: number, dataUrl: string) => {
    const img = new Image();
    await new Promise<void>((resolve) => {
      img.onload = () => resolve();
      img.onerror = () => resolve();
      img.src = dataUrl;
    });
    if (!img.naturalWidth) return;
    const next = new Map(sketchImagesRef.current);
    next.set(id, img);
    sketchImagesRef.current = next;
    setSketchImagesState(next);
  };
  const uploadSketchPixels = async (canvas: HTMLCanvasElement, title: string, editLog: string[]) => {
    const dataUrl = canvas.toDataURL("image/png");
    const uploaded = await api.uploadPhoto({
      title: title.slice(0, 80),
      document: JSON.stringify({
        kind: "photo", width: canvas.width, height: canvas.height,
        originalFormat: "PNG", storedFormat: "PNG", editLog, sunnyStatus: "idle",
      }),
      imageBase64: dataUrl.split(",")[1] ?? "",
      mimeType: "image/png",
      openInPhoto: false,
    });
    await cacheSketchImage(uploaded.photo.id, dataUrl);
    return uploaded.photo.id;
  };
  const finishSketchGrab = async (
    selection: SketchSelection,
    canvas: HTMLCanvasElement,
    bounds: { x: number; y: number; width: number; height: number },
    options: { cut: boolean; dx?: number; dy?: number; busy: string; done: string },
  ) => {
    const before = sketchRef.current;
    if (before.layers.length >= MAX_SKETCH_LAYERS) {
      setNotice(`已经 ${MAX_SKETCH_LAYERS} 层了，先删掉一层再抓取`);
      return false;
    }
    setSketchSelectionBusy(options.busy);
    try {
      const sourceName = before.layers.find((l) => l.id === selection.layerId)?.name ?? "当前层";
      const drawingId = await uploadSketchPixels(canvas, `抓取 · ${sourceName}`, ["涂画抓取"]);
      const doc = sketchRef.current;
      const at = doc.layers.findIndex((l) => l.id === selection.layerId);
      const source = doc.layers[at];
      if (!source || doc.layers.length >= MAX_SKETCH_LAYERS) {
        setNotice("抓取的图存好了，但原来的图层已经不在了，这次没放进画里");
        return false;
      }
      const layers = doc.layers.map((l) => l.id === selection.layerId && options.cut
        ? { ...l, visible: true, shapes: [...l.shapes, { t: "cut" as const, pts: selection.pts, seq: nextSketchSeq(doc) }] }
        : l);
      const layer = newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name), "抓取"), {
        opacity: source.opacity,
        image: {
          drawingId,
          x: bounds.x + (options.dx ?? 0),
          y: bounds.y + (options.dy ?? 0),
          width: bounds.width,
          height: bounds.height,
        },
      });
      layers.splice(at + 1, 0, layer);
      setDraft(null);
      clearSketchSelection();
      commitSketch({ ...doc, layers, currentLayer: layer.id });
      void invalidate();
      setNotice(options.done);
      return true;
    } catch {
      setNotice("抓取没存上，画还是原来的样子，再试一次");
      return false;
    } finally {
      setSketchSelectionBusy("");
    }
  };
  const grabbedSketchRegion = () => {
    const selection = sketchSelectionRef.current;
    const doc = sketchRef.current;
    const layer = selection ? doc.layers.find((l) => l.id === selection.layerId) : undefined;
    if (!selection || !layer) return null;
    if (layer.image && !sketchImagesRef.current.has(layer.image.drawingId)) {
      setNotice("这一层的原图还没拿回来，等一下再抓");
      return null;
    }
    const grabbed = grabLayerRegion(doc, layer, selection.pts, sketchImagesRef.current);
    if (!grabbed) setNotice("选区里这一层是空的，没有东西可抓；先看看是不是选对了图层");
    return grabbed ? { selection, layer, ...grabbed } : null;
  };
  const grabSketchToLayer = async () => {
    const grabbed = grabbedSketchRegion();
    if (!grabbed) return;
    await finishSketchGrab(grabbed.selection, grabbed.canvas, grabbed.bounds, {
      cut: false, busy: "正在抓成新图层…",
      done: "抓成新图层了，就在原来那层上面；原层没动，点撤销能拿掉",
    });
  };
  const recolourSketchSelection = async () => {
    const grabbed = grabbedSketchRegion();
    if (!grabbed) return;
    await finishSketchGrab(grabbed.selection, recolourRegion(grabbed.canvas, color), grabbed.bounds, {
      cut: true, busy: "正在给选区换颜色…",
      done: "选区换成当前颜色了，其他地方没动；点撤销能回来",
    });
  };
  const deleteSketchSelection = () => {
    const selection = sketchSelectionRef.current;
    const doc = sketchRef.current;
    if (!selection || !doc.layers.some((l) => l.id === selection.layerId)) return;
    clearSketchSelection();
    commitSketch(mapSketchLayer(doc, selection.layerId, (l) => ({
      ...l, visible: true, shapes: [...l.shapes, { t: "cut" as const, pts: selection.pts, seq: nextSketchSeq(doc) }],
    })));
    setNotice("选区删掉了，只删当前层；点撤销能找回来");
  };

  // ---- 2D pointer handling ----
  const pointOf = (e: ReactPointerEvent<HTMLCanvasElement>): Pt => {
    const rect = e.currentTarget.getBoundingClientRect();
    const logical = mode === "sketch"
      ? { w: sketchRef.current.width, h: sketchRef.current.height }
      : { w: BOARD, h: BOARD };
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * logical.w),
      y: Math.round(((e.clientY - rect.top) / rect.height) * logical.h),
    };
  };
  const cellOf = (p: Pt): Cell | null => {
    const size = pixelRef.current.size;
    const x = Math.floor((p.x - view.x) / view.scale / (BOARD / size));
    const y = Math.floor((p.y - view.y) / view.scale / (BOARD / size));
    return x >= 0 && y >= 0 && x < size && y < size ? [x, y] : null;
  };

  /** Canvas pixels to sheet pixels, through this screen's own pan/zoom. */
  const sheetPoint = (raw: Pt): Pt => ({
    x: Math.round((raw.x - sketchView.x) / sketchView.scale + sketchRef.current.originX),
    y: Math.round((raw.y - sketchView.y) / sketchView.scale + sketchRef.current.originY),
  });
  const viewSize = () => (mode === "sketch"
    ? { w: sketchRef.current.width, h: sketchRef.current.height }
    : { w: BOARD, h: BOARD });
  const report2dCoordinate = (raw: Pt) => {
    if (mode === "sketch") {
      const at = sheetPoint(raw);
      setCoordinate({ mode, x: at.x, y: at.y });
    } else if (mode === "pixel") {
      const cell = cellOf(raw);
      if (cell) setCoordinate({ mode, x: cell[0], y: cell[1] });
    }
  };
  const setLocalView = (next: PixelView) => {
    const { w, h } = viewSize();
    if (mode === "sketch") setSketchView(clampView(next, w, h));
    else setView(clampView(next, w, h));
  };

  const paintStroke = () => {
    const s = strokeRef.current;
    if (!s) return;
    const cells = [...activeLayer(s.before).cells];
    const value = s.tool === "eraser" ? null : color;
    const points = pixelPerfect ? pixelPerfectCells(s.points) : s.points;
    mirrorCells(points, s.before.size, symmetry).forEach(([x, y]) => {
      cells[y * s.before.size + x] = value;
    });
    setPixel(withActiveCells(s.before, cells));
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic pointers */ }
    const raw = pointOf(e);
    report2dCoordinate(raw);
    canvasPointersRef.current.set(e.pointerId, raw);
    if (canvasPointersRef.current.size === 2) {
      // A second finger means look, not draw: the stroke it interrupted
      // is put back exactly as it was, then pinch zooms and the pair
      // travelling together pans.
      setDraft(null);
      setSketchSelectionDraft(null);
      setSketchMovePreview(null);
      sketchSelectionDragRef.current = null;
      dragStart.current = null;
      panRef.current = null;
      if (strokeRef.current) { setPixel(strokeRef.current.before); strokeRef.current = null; }
      const [a, b] = [...canvasPointersRef.current.values()];
      pinchRef.current = a && b
        ? { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
        : null;
      return;
    }
    if (canvasPointersRef.current.size > 2) return;
    const p = mode === "sketch" ? sheetPoint(raw) : raw;
    if (mode === "pixel") {
      if (pixelTool === "move") {
        panRef.current = { at: p, view };
        return;
      }
      const cell = cellOf(p);
      if (!cell) return;
      if (pixelTool === "picker") {
        const picked = pixelRef.current.cells[cell[1] * pixelRef.current.size + cell[0]];
        if (picked) {
          setColor(picked);
          setPixelTool("pen");
          setNotice("颜色取过来了，接着画吧");
        } else setNotice("这一格是空的，没有颜色");
        return;
      }
      if (pixelTool === "fill" || pixelTool === "dither") {
        let doc = pixelRef.current;
        mirrorCells([cell], doc.size, symmetry).forEach(([x, y]) => {
          doc = pixelTool === "fill"
            ? withActiveCells(doc, floodFill(doc, x, y, color))
            : ditherFill(doc, x, y, color, ditherPattern);
        });
        commitPixel(doc);
        return;
      }
      if (pixelTool === "replace") {
        const next = replaceColor(pixelRef.current, cell[0], cell[1], color);
        if (next) {
          commitPixel(next);
          setNotice("同色都换好了");
        } else setNotice("这一格是空的，点一种颜色");
        return;
      }
      strokeRef.current = { before: pixelRef.current, last: cell, start: cell, points: [cell], tool: pixelTool };
      paintStroke();
      return;
    }
    if (sketchTool === "move") {
      panRef.current = { at: raw, view: sketchView };
      return;
    }
    // Drawing into a hidden layer would look like nothing happened.
    const current = currentSketchLayer(sketchRef.current);
    if (!current.visible) {
      changeSketch(mapSketchLayer(sketchRef.current, current.id, (l) => ({ ...l, visible: true })));
      setNotice(`「${current.name}」本来隐藏着，已经显示出来了，现在画的就是这层`);
    }
    if (sketchTool === "select") {
      if (sketchSelectionBusy) return;
      const selection = sketchSelectionRef.current;
      if (sketchSelectionMoving && selection) {
        if (!pointInRegion(p, selection.pts)) {
          setNotice("按住橙色选区里面拖，才能把抓到的东西挪走");
          return;
        }
        const grabbed = grabbedSketchRegion();
        if (!grabbed) return;
        sketchSelectionDragRef.current = { kind: "move", start: p };
        setDraft({ t: "cut", pts: selection.pts });
        setSketchMovePreview({
          dx: 0, dy: 0, image: grabbed.canvas,
          x: grabbed.bounds.x, y: grabbed.bounds.y, opacity: grabbed.layer.opacity,
        });
        return;
      }
      setSketchSelection(null);
      setSketchSelectionMoving(false);
      setSketchMovePreview(null);
      sketchSelectionDragRef.current = { kind: sketchSelectKind, start: p };
      setSketchSelectionDraft(sketchSelectKind === "rect" ? rectRegion(p, p) : [p]);
      return;
    }
    if (sketchTool === "text") {
      setTextAt(p);
      setTextValue("");
      setSheet("text");
      return;
    }
    if (sketchTool === "curve") {
      const pts = [...curvePts, p];
      if (pts.length < 3) { setCurvePts(pts); scheduleAutosave("sketch"); }
      else {
        const [a, bend, b] = pts as [Pt, Pt, Pt];
        const c = { x: Math.round(2 * bend.x - (a.x + b.x) / 2), y: Math.round(2 * bend.y - (a.y + b.y) / 2) };
        addSketchShape({ t: "curve", color, w: width, a, c, b });
        setCurvePts([]);
      }
      return;
    }
    dragStart.current = p;
    if (sketchTool === "pen" || sketchTool === "eraser") {
      setDraft({ t: sketchTool, color, w: sketchTool === "eraser" ? width * 4 : width, pts: [p] });
    } else {
      setDraft({ t: sketchTool, color, w: width, fill: filled, a: p, b: p });
    }
  };

  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const raw = pointOf(e);
    report2dCoordinate(raw);
    if (canvasPointersRef.current.has(e.pointerId)) canvasPointersRef.current.set(e.pointerId, raw);
    if (canvasPointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...canvasPointersRef.current.values()];
      if (a && b) {
        const { w, h } = viewSize();
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const before = pinchRef.current;
        const zoomed = zoomViewAt(mode === "sketch" ? sketchView : view, d / before.d, mid.x, mid.y, w, h);
        setLocalView({ ...zoomed, x: zoomed.x + (mid.x - before.mid.x), y: zoomed.y + (mid.y - before.mid.y) });
        pinchRef.current = { d, mid };
      }
      return;
    }
    const p = mode === "sketch" ? sheetPoint(raw) : raw;
    if (mode === "pixel") {
      if (panRef.current) {
        const { at, view: v } = panRef.current;
        setView(clampView({ scale: v.scale, x: v.x + (raw.x - at.x), y: v.y + (raw.y - at.y) }, BOARD, BOARD));
        return;
      }
      const s = strokeRef.current;
      if (!s) return;
      const cell = cellOf(p);
      if (!cell || (cell[0] === s.last[0] && cell[1] === s.last[1])) return;
      if (s.tool === "line") s.points = lineCells(s.start, cell);
      else s.points = [...s.points, ...lineCells(s.last, cell).slice(1)];
      s.last = cell;
      paintStroke();
      return;
    }
    if (panRef.current) {
      const { at, view: v } = panRef.current;
      setSketchView(clampView({ scale: v.scale, x: v.x + (raw.x - at.x), y: v.y + (raw.y - at.y) }, sketchRef.current.width, sketchRef.current.height));
      return;
    }
    const selectionDrag = sketchSelectionDragRef.current;
    if (selectionDrag) {
      if (selectionDrag.kind === "rect") setSketchSelectionDraft(rectRegion(selectionDrag.start, p));
      else if (selectionDrag.kind === "lasso") {
        const pts = sketchSelectionDraftRef.current ?? [selectionDrag.start];
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 4) setSketchSelectionDraft([...pts, p]);
      } else {
        const preview = sketchMovePreviewRef.current;
        const doc = sketchRef.current;
        if (preview) {
          setSketchMovePreview({
            ...preview,
            dx: Math.min(doc.originX + doc.width - preview.x - preview.image.width, Math.max(doc.originX - preview.x, p.x - selectionDrag.start.x)),
            dy: Math.min(doc.originY + doc.height - preview.y - preview.image.height, Math.max(doc.originY - preview.y, p.y - selectionDrag.start.y)),
          });
        }
      }
      return;
    }
    const d = draftRef.current;
    if (!d || !dragStart.current) return;
    if (d.t === "pen" || d.t === "eraser") {
      const last = d.pts[d.pts.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 4) setDraft({ ...d, pts: [...d.pts, p] });
    } else if (d.t === "line" || d.t === "rect" || d.t === "ellipse" || d.t === "arrow") {
      setDraft({ ...d, b: p });
    }
  };

  const onUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    report2dCoordinate(pointOf(e));
    const wasPinch = pinchRef.current != null;
    canvasPointersRef.current.delete(e.pointerId);
    if (wasPinch) {
      if (canvasPointersRef.current.size < 2) pinchRef.current = null;
      return;
    }
    if (mode === "pixel") {
      panRef.current = null;
      const s = strokeRef.current;
      strokeRef.current = null;
      if (s) {
        setPixelPast((p) => [...p.slice(-79), s.before]);
        setPixelFuture([]);
        scheduleAutosave("pixel");
      }
      return;
    }
    const selectionDrag = sketchSelectionDragRef.current;
    if (selectionDrag) {
      sketchSelectionDragRef.current = null;
      if (selectionDrag.kind === "move") {
        const selection = sketchSelectionRef.current;
        const preview = sketchMovePreviewRef.current;
        if (!selection || !preview || (preview.dx === 0 && preview.dy === 0)) {
          setDraft(null);
          setSketchMovePreview(null);
          return;
        }
        void finishSketchGrab(selection, preview.image, {
          x: preview.x, y: preview.y, width: preview.image.width, height: preview.image.height,
        }, {
          cut: true, dx: preview.dx, dy: preview.dy, busy: "正在把选区挪过去…",
          done: "选区挪好了，原来的地方空出来了；点撤销能回来",
        }).then((ok) => {
          if (!ok) { setDraft(null); setSketchMovePreview(null); }
        });
        return;
      }
      const rawPts = sketchSelectionDraftRef.current ?? [];
      const pts = selectionDrag.kind === "lasso" ? slimPts(rawPts) : rawPts;
      const bounds = pts.length ? regionBounds(pts, sketchRef.current) : { width: 0, height: 0 };
      setSketchSelectionDraft(null);
      if (pts.length >= 3 && bounds.width >= 8 && bounds.height >= 8) {
        setSketchSelection({ layerId: sketchRef.current.currentLayer, pts });
        setNotice("选好了。再选抓成图层、移动、删除或换颜色");
      } else {
        setSketchSelection(null);
        setNotice("选区太小了，按住拖大一点");
      }
      return;
    }
    if (panRef.current) { panRef.current = null; return; }
    const d = draftRef.current;
    dragStart.current = null;
    setDraft(null);
    if (!d) return;
    if ((d.t === "line" || d.t === "rect" || d.t === "ellipse" || d.t === "arrow") && Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) < 6) return;
    addSketchShape(d.t === "pen" || d.t === "eraser" ? { ...d, pts: slimPts(d.pts) } : d);
  };

  const zoom = (factor: number) => {
    setView((v) => zoomViewAt(v, factor, BOARD / 2, BOARD / 2, BOARD, BOARD));
  };
  const zoomSketch = (factor: number) => {
    const { width, height } = sketchRef.current;
    setSketchView((v) => zoomViewAt(v, factor, width / 2, height / 2, width, height));
  };
  /** A mouse wheel zooms where it points, on the big screens. */
  const onCanvasWheel = (e: { clientX: number; clientY: number; deltaY: number; currentTarget: HTMLCanvasElement }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h } = viewSize();
    const at = { x: ((e.clientX - rect.left) / rect.width) * w, y: ((e.clientY - rect.top) / rect.height) * h };
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    if (mode === "sketch") setSketchView((v) => zoomViewAt(v, factor, at.x, at.y, w, h));
    else setView((v) => zoomViewAt(v, factor, at.x, at.y, w, h));
  };

  // ---- formal save (autosave already keeps Sunny in sync; no send flow) ----
  const save = useMutation({
    mutationFn: async () => {
      const m = modeRef.current;
      const timer = autosaveTimers.current[m];
      if (timer) clearTimeout(timer);
      return enqueue(async () => {
        autosaveDirty.current[m] = false;
        try {
          const saved = await api.saveDrawing({
            id: metaRefs.current[m].id,
            title: (metaRefs.current[m].title || defaultTitle(m)).slice(0, 60),
            document: documentFor(m),
            pngBase64: pngFor(m),
            baseUpdatedAt: syncedRef.current[m].id === metaRefs.current[m].id ? syncedRef.current[m].updatedAt : null,
          });
          syncedRef.current[m] = { id: saved.id, updatedAt: saved.saved_at };
          keepRescued(m, saved.rescued_document);
          setMeta(m, { id: saved.id, title: saved.title });
          return { mode: m };
        } catch (e) {
          autosaveDirty.current[m] = true;
          queueAutosave(m, 900);
          throw e;
        }
      });
    },
    onSuccess: (r) => {
      if (!autosaveDirty.current[r.mode]) {
        setSaveStates((s) => ({ ...s, [r.mode]: { state: "saved" as const, at: new Date().toISOString() } }));
      }
      setNotice("保存好了。想让 Sunny 改，直接在聊天里说就行");
    },
    onError: () => setNotice("没保存上，请再试一次。画还在画板上，自动保存也会再试"),
    onSettled: invalidate,
  });

  const openDrawing = useMutation({
    mutationFn: async (input: { id: number; keepHistory?: boolean; successNotice?: string; result?: SunnyResult }) => {
      // Nothing unsaved may be replaced: flush first, and stop if it failed.
      await enqueue(flushAllAutosaves);
      if ((["sketch", "pixel", "three"] as Mode[]).some((m) => autosaveDirty.current[m])) {
        throw new Error("还有画没保存上，正在重试，保存好再打开");
      }
      const [got, history] = await Promise.all([
        api.getDrawing({ id: input.id }),
        input.keepHistory ? Promise.resolve(undefined) : api.getUndoHistory({ id: input.id }).catch(() => undefined),
      ]);
      return { ...got, history, input };
    },
    onSuccess: ({ drawing, history, input }) => {
      if (!drawing) {
        setNotice("这幅画没找到");
        return;
      }
      const m = applyDrawing(drawing, { keepHistory: input.keepHistory, history });
      if (!m) {
        setNotice("这幅只有图片，点「看大图」看");
        return;
      }
      autosaveTokens.current[m] += 1;
      autosaveVersions.current[m] += 1;
      autosaveDirty.current[m] = false;
      rememberBoard({
        activeMode: m,
        ...(m === "sketch" ? { sketchId: drawing.id } : m === "pixel" ? { pixelId: drawing.id } : { threeId: drawing.id }),
      });
      setSaveStates((s) => ({ ...s, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      if (input.result) setSunnyResult(input.result);
      setSheet(null);
      setNotice(input.successNotice ?? (drawing.origin === "sunny" ? "这是 Sunny 改好的，你接着改会自动存成你的" : "打开了，接着画吧"));
    },
    onError: (e) => setNotice(e instanceof Error && e.message.includes("没保存上") ? e.message : "没打开，请再试一次"),
  });

  // A version Sunny writes back from chat lands straight on the control
  // device — but only while the user is actually waiting on a canvas.
  // Every other screen gets the same content by sync, in the area it
  // belongs to, without being carried off the tab it is on. And this
  // screen is not carried off either when the user has deliberately
  // moved to another area (照片区/AI图/…), tapped a tab after the
  // version was written, is mid-stroke, or the version is minutes old
  // and only just synced over: then it is a notice, not a yank — the
  // content is already synced into its area either way. That yank,
  // repeated for every version of a work in progress, is what read as
  // "老是自动切换到像素3D区" (v4.8).
  useEffect(() => {
    if (!drawings.data) return;
    const rows = drawings.data.drawings.filter((d) => !d.trashed_at && d.origin === "sunny" && ["sketch", "pixel", "three"].includes(d.mode));
    if (!seenSunnyRef.current) {
      // First list after an open/remount: everything already on the
      // board is history, not news — the restore already shows it.
      seenSunnyRef.current = readSeenSunny();
      rows.forEach((d) => seenSunnyRef.current?.add(d.id));
      writeSeenSunny(seenSunnyRef.current);
      return;
    }
    const fresh = rows.filter((d) => !seenSunnyRef.current?.has(d.id));
    if (!fresh.length) return;
    if (!deviceState) return; // the first heartbeat says who is being controlled
    rows.forEach((d) => seenSunnyRef.current?.add(d.id));
    if (seenSunnyRef.current) writeSeenSunny(seenSunnyRef.current);
    const found = fresh[0];
    if (!found) return;
    if (deviceState.control.device_id !== thisDeviceId) {
      const who = deviceState.devices.find((d) => d.id === deviceState.control.device_id);
      setNotice(`Sunny 改好了，内容已经同步过来${who ? `（当前操控的是${who.name}，这台不跳过去）` : ""}`);
      return;
    }
    const areaLabel = found.mode === "sketch" ? "涂画" : found.mode === "pixel" ? "像素2D" : "像素3D/3D";
    const writtenAt = new Date(found.created_at).getTime();
    const userMovedOn =
      sheetRef.current != null
      || pointerDownRef.current > 0
      || (lastManualTabAtRef.current > 0 && Date.now() - lastManualTabAtRef.current < 3 * 60_000)
      || Date.now() - writtenAt > 5 * 60_000;
    if (userMovedOn && (modeRef.current !== found.mode || sheetRef.current != null)) {
      setNotice(`Sunny 改好了「${found.title}」，已经同步到${areaLabel}区，点上面的标签就能看`);
      return;
    }
    // Sync may have brought the content already; then landing it is just
    // showing its tab, not opening it over itself (which would put a
    // no-change step on the undo stack).
    if (metaRefs.current[found.mode as Mode]?.id === found.id) {
      setMode(found.mode as Mode);
      setSheet(null);
      setSunnyResult({ sourceId: found.source_id, polishedId: found.id, note: found.note, showing: "sunny" });
      setNotice("Sunny 改好了，已经显示在画板上");
      return;
    }
    openDrawing.mutate({
      id: found.id,
      keepHistory: true,
      successNotice: "Sunny 改好了，已经显示在画板上",
      result: { sourceId: found.source_id, polishedId: found.id, note: found.note, showing: "sunny" },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings.data, deviceState?.control.device_id]);

  const handleDeleted = (ids: number[]) => {
    ids.forEach((id) => {
      // Deleting what is open blanks that board too, so the next stroke
      // cannot resurrect the deleted drawing.
      (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
        if (metaRefs.current[m].id !== id) return;
        autosaveTokens.current[m] += 1;
        autosaveVersions.current[m] += 1;
        autosaveDirty.current[m] = false;
        setMeta(m, { id: null, title: "" });
        setSaveStates((st) => ({ ...st, [m]: { state: "idle" as const } }));
        if (m === "sketch") { setSketch(emptySketch()); setCurvePts([]); setSketchPast([]); setSketchFuture([]); }
        else if (m === "pixel") { setPixel(emptyPixel(pixelRef.current.size)); setPixelPast([]); setPixelFuture([]); }
        else { setThree(emptyThree()); setSelectedObject(null); setThreePast([]); setThreeFuture([]); }
      });
      // A 底图 original deleted into the bin keeps its layer: the file is
      // still there, cleanup protects an original still in use, and
      // fetching it back must find the sketch exactly as it was.
      if (videoSource.id === id) setVideoSource({ kind: "sketch", id: null });
    });
    void queryClient.invalidateQueries({ queryKey: ["ai"] });
  };
  const newDrawing = async (m: Mode) => {
    await runAutosave(m);
    if (autosaveDirty.current[m]) {
      setNotice("上一幅还没保存上，正在重试，保存好再新建");
      return;
    }
    autosaveTokens.current[m] += 1;
    setMeta(m, { id: null, title: "" });
    setSaveStates((s) => ({ ...s, [m]: { state: "idle" as const } }));
    if (m === "sketch") {
      commitSketch(emptySketch());
      setCurvePts([]);
    } else if (m === "pixel") {
      commitPixel(emptyPixel(pixelRef.current.size));
      setView({ scale: 1, x: 0, y: 0 });
    } else {
      commitThree(emptyThree(), { linked: false });
      setSelectedObject(null);
    }
    switchMode(m);
    setSheet(null);
    setSunnyResult(null);
    setNotice("新的一张。上一幅在「素材管理」里，点撤销也能找回");
  };


  // ---- 多设备心跳与内容同步 ----
  // One cloud project, several screens. Every two seconds this screen
  // says it is here, which tab it is on and where it is looking (its own
  // pan/zoom and 3D camera, saved per device on the server), and gets
  // back the online list, the control choice and the cloud version of
  // each editable area. Behind in an area, it fetches just that document
  // — never while a finger is down, a stroke is unsaved or a save is in
  // flight, so the stroke being drawn is never replaced under the hand.
  // 照片/音频/AI图/视频/实时帧 already poll their own state the same way.
  const syncRemoteMode = async (m: Mode, remote: DeviceControl["sync"][Mode], serverNow: string) => {
    if (remoteSyncingRef.current[m] || autosaveDirty.current[m] || autosaveInFlightRef.current[m] || pointerDownRef.current > 0) return;
    if (!remote) {
      const localId = metaRefs.current[m].id;
      if (localId != null && syncedRef.current[m].id === localId) {
        handleDeleted([localId]);
        syncedRef.current[m] = { id: null, updatedAt: null };
      }
      return;
    }
    if (syncedRef.current[m].id === remote.id && syncedRef.current[m].updatedAt === remote.updated_at) {
      if (metaRefs.current[m].title !== remote.title) setMeta(m, { id: remote.id, title: remote.title });
      return;
    }
    // Give the editing screen's undo stack (saved a beat after its
    // autosave) time to land, so the stack that arrives is the newest.
    if (new Date(serverNow).getTime() - new Date(remote.updated_at).getTime() < 600) return;
    remoteSyncingRef.current[m] = true;
    try {
      const keepHistory = remote.origin === "sunny" && syncedRef.current[m].id !== remote.id;
      const [{ drawing }, history] = await Promise.all([
        api.getDrawing({ id: remote.id }),
        keepHistory ? Promise.resolve(undefined) : api.getUndoHistory({ id: remote.id }).catch(() => undefined),
      ]);
      if (!drawing || autosaveDirty.current[m] || autosaveInFlightRef.current[m] || pointerDownRef.current > 0) return;
      if (applyDrawing(drawing, { activate: false, remote: true, keepHistory, history })) {
        setSaveStates((st) => ({ ...st, [m]: { state: "saved" as const, at: drawing.updated_at } }));
      }
    } catch { /* the next heartbeat tries again */ }
    finally { remoteSyncingRef.current[m] = false; }
  };
  heartbeatRef.current = async () => {
    if (heartbeatBusyRef.current) return;
    heartbeatBusyRef.current = true;
    try {
      const areas = ["ai", "photo", "video", "audio", "live", "gallery", "settings", "help"] as const;
      const open = sheetRef.current;
      const area = open && (areas as readonly string[]).includes(open)
        ? open as typeof areas[number]
        : modeRef.current === "three"
          ? (shownView(threeRef.current) === "voxel" ? "pixel3d" as const : "three" as const)
          : modeRef.current;
      const title = area === "photo" ? photoState.data?.current?.title ?? ""
        : area === "audio" ? audioState.data?.current?.title ?? ""
        : area === "ai" ? ai.data?.current?.title ?? ""
        : metaRefs.current[modeRef.current].title;
      const next = await api.heartbeatBoardDevice({
        id: thisDeviceId,
        ...inferredDevice(),
        area,
        currentTitle: title.slice(0, 80),
        sketchId: metaRefs.current.sketch.id,
        pixelId: metaRefs.current.pixel.id,
        threeId: metaRefs.current.three.id,
        visible: document.visibilityState !== "hidden",
        views: viewsSettledRef.current
          ? { sketch: sketchView, pixel: view, camera: cameraRef.current, coordinateFontSize }
          : null,
        lastInteractionAt: lastInteractionRef.current,
      });
      setDeviceState(next);
      if (!viewsSettledRef.current) {
        viewsSettledRef.current = true;
        const kept = next.devices.find((d) => d.id === thisDeviceId)?.views;
        if (kept) {
          setSketchView(clampView(kept.sketch, sketchRef.current.width, sketchRef.current.height));
          setView(clampView(kept.pixel, BOARD, BOARD));
          cameraRef.current = kept.camera;
          setCoordinateFontSize(kept.coordinateFontSize);
          setCameraVersion((v) => v + 1);
        }
      }
      setRetentionDays(next.sync.retention_days);
      // One switch for the whole board; a screen in the middle of flipping
      // it keeps its own answer until the server replies.
      if (!photoLinkBusyRef.current) {
        setPhotoLink(next.sync.photo_link);
        setPhotoLinkLayerId(next.sync.photo_link_layer_id);
      }
      if (!aiLinkBusyRef.current) {
        setAiLink(next.sync.ai_link);
        setAiLinkLayerId(next.sync.ai_link_layer_id);
      }
      (["sketch", "pixel", "three"] as Mode[]).forEach((m) => void syncRemoteMode(m, next.sync[m], next.server_now));
    } catch { /* offline for a beat; the next heartbeat says it all again */ }
    finally { heartbeatBusyRef.current = false; }
  };
  useEffect(() => {
    if (!boardLoaded) return;
    void heartbeatRef.current();
    const t = setInterval(() => void heartbeatRef.current(), 2000);
    const again = () => void heartbeatRef.current();
    document.addEventListener("visibilitychange", again);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", again); };
  }, [boardLoaded]);
  useEffect(() => {
    if (boardLoaded && viewsSettledRef.current) void heartbeatRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordinateFontSize]);
  // Switching tab says so at once, not up to two seconds later.
  useEffect(() => {
    if (boardLoaded) void heartbeatRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, sheet]);
  // This screen's own last area, for the next open/remount (v4.8).
  useEffect(() => {
    if (!boardLoaded) return;
    try {
      localStorage.setItem(LAST_AREA_KEY, JSON.stringify({
        mode,
        sheet: sheet && RESTORABLE_SHEETS.includes(sheet as RestorableSheet) ? sheet : null,
      }));
    } catch { /* private mode: reopening falls back to the shared mode */ }
  }, [boardLoaded, mode, sheet]);
  useEffect(() => {
    const down = () => { pointerDownRef.current += 1; lastInteractionRef.current = Date.now(); };
    const up = () => { pointerDownRef.current = Math.max(0, pointerDownRef.current - 1); lastInteractionRef.current = Date.now(); };
    const touched = () => { lastInteractionRef.current = Date.now(); };
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", touched);
    window.addEventListener("wheel", touched, { passive: true });
    const released = () => { pointerDownRef.current = 0; };
    window.addEventListener("blur", released);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", touched);
      window.removeEventListener("wheel", touched);
      window.removeEventListener("blur", released);
    };
  }, []);

  // ---- video zone: any drawing + an action prompt, generated in the background ----
  const syncVideo = (prompt: string, source: VideoSource) => {
    videoDirtyRef.current = true;
    videoPendingRef.current = { prompt, source };
    if (videoTimerRef.current) clearTimeout(videoTimerRef.current);
    videoTimerRef.current = setTimeout(() => void enqueue(flushVideo), 250);
  };
  const flushVideo = async () => {
    const pending = videoPendingRef.current;
    if (!pending) return;
    videoPendingRef.current = null;
    try {
      await api.updateVideoState({
        prompt: pending.prompt, sourceKind: pending.source.kind, sourceId: pending.source.id,
      });
      if (!videoPendingRef.current) videoDirtyRef.current = false;
    } catch {
      videoPendingRef.current = videoPendingRef.current ?? pending;
      videoTimerRef.current = setTimeout(() => void enqueue(flushVideo), 1000);
    }
  };
  const chooseVideoSource = (source: VideoSource) => {
    setVideoSource(source);
    setVideoError("");
    syncVideo(videoPrompt, source);
  };
  const imageUrlToCanvas = async (url: string): Promise<HTMLCanvasElement> => {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("这张图读不出来，请换一幅或再试一次。"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")?.drawImage(img, 0, 0);
    return canvas;
  };
  const canvasToVideoImage = (source: HTMLCanvasElement, pixelated: boolean) => {
    const scale = Math.min(1, 720 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("画面没准备好，请再试一次。");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = !pixelated;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (png.length <= 900_000) return { imageBase64: png.split(",")[1] ?? "", mimeType: "image/png" as const };
    return { imageBase64: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] ?? "", mimeType: "image/jpeg" as const };
  };
  const videoSourceImage = async () => {
    const kind = videoSource.kind;
    if (kind === "sketch" || kind === "pixel" || kind === "three") {
      await runAutosave(kind);
      if (autosaveDirty.current[kind]) throw new Error("原画还没保存上，正在重试，保存好再生成。");
      let canvas: HTMLCanvasElement;
      if (kind === "sketch") canvas = sketchExportCanvas(sketchRef.current, { white: true, images: sketchImagesRef.current });
      else if (kind === "pixel") canvas = pixelExportCanvas(pixelRef.current);
      else {
        const shot = screenshotRef.current?.();
        if (shot) canvas = await imageUrlToCanvas(shot);
        else {
          const id = metaRefs.current.three.id;
          const { drawing } = id ? await api.getDrawing({ id }) : { drawing: null };
          if (!drawing?.imageUrl) throw new Error("3D 画面还没存下来，先切到 3D 看一眼再回来生成。");
          canvas = await imageUrlToCanvas(drawing.imageUrl);
        }
      }
      return {
        ...canvasToVideoImage(canvas, kind === "pixel"),
        sourceId: metaRefs.current[kind].id,
        sourceTitle: metaRefs.current[kind].title || defaultTitle(kind),
      };
    }
    if (kind === "ai") {
      const current = ai.data?.current;
      if (!current?.imageUrl) throw new Error("还没有 AI 图，先去 AI图 生成一张。");
      return { ...canvasToVideoImage(await imageUrlToCanvas(current.imageUrl), false), sourceId: current.id, sourceTitle: current.title };
    }
    if (!videoSource.id) throw new Error("先在下面选一幅画。");
    await enqueue(flushAllAutosaves);
    await thumbChain.current;
    const { drawing } = await api.getDrawing({ id: videoSource.id });
    if (!drawing) throw new Error("这幅画没找到，换一幅吧。");
    if (drawing.imageUrl) {
      return { ...canvasToVideoImage(await imageUrlToCanvas(drawing.imageUrl), drawing.mode === "pixel"), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    const doc = JSON.parse(drawing.document) as Record<string, unknown>;
    if (doc.kind === "sketch" && (Array.isArray(doc.shapes) || Array.isArray(doc.layers))) {
      return { ...canvasToVideoImage(sketchExportCanvas(normalizeSketchDoc(doc), { white: true, images: sketchImagesRef.current }), false), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    if (doc.kind === "pixel") {
      const px = normalizePixelDoc(doc as { size: number; cells: (string | null)[] });
      return { ...canvasToVideoImage(pixelExportCanvas(px), true), sourceId: drawing.id, sourceTitle: drawing.title };
    }
    throw new Error("这幅画还没有图片，先打开它看一眼再回来生成。");
  };
  const startVideo = useMutation({
    mutationFn: async () => {
      const prompt = videoPrompt.trim();
      setVideoTaskPrompt(prompt);
      const image = await videoSourceImage();
      return api.requestVideo({ prompt, ...image });
    },
    onSuccess: (r) => {
      setVideoJobId(r.id);
      setVideoError("");
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ["video"] });
    },
    onError: (e) => setVideoError(e instanceof Error ? e.message : "视频任务没发出去，请再试一次。"),
  });
  const openVideo = () => {
    setVideoError("");
    setDrawerOpen(false);
    // Opening the video area always lands on the newest finished video.
    setVideoJobId(null);
    setVideoPromptOpen(false);
    chooseVideoSource({ kind: modeRef.current, id: null });
    setSheet("video");
  };
  const videos = (drawings.data?.drawings ?? [])
    .filter((d) => d.mode === "video" && !d.trashed_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const pendingVideos = videos.filter((d) => d.video?.status === "pending");
  // A video that was generating and no longer is gets a finishing line in the
  // 信息区; it rests there a few seconds, then flows out on its own.
  useEffect(() => {
    if (!drawings.data) return;
    const current = new Map(pendingVideos.map((v) => [v.id, v.video?.prompt || v.title]));
    for (const [id, prompt] of pendingVideoInfoRef.current) {
      if (current.has(id)) continue;
      const row = videos.find((v) => v.id === id);
      if (row?.video?.status === "done") {
        setInfoFlash({ id: `video-done-${id}`, text: infoTaskText("视频生成好了", prompt, false), tone: "done", urgent: true });
      } else if (row?.video?.status === "failed") {
        setInfoFlash({ id: `video-failed-${id}`, text: infoTaskText("视频没生成出来", row.video.error || prompt, false), tone: "error", urgent: true });
      }
    }
    pendingVideoInfoRef.current = current;
    // videos and pendingVideos are derived from this response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings.data]);
  useEffect(() => {
    if (!infoFlash) return;
    const t = setTimeout(() => setInfoFlash((f) => (f?.id === infoFlash.id ? null : f)), 6500);
    return () => clearTimeout(t);
  }, [infoFlash]);
  const latestDoneVideo = videos.find((d) => d.video?.status === "done" && d.video.url) ?? null;
  // A version still generating never takes the big screen: it is only a small
  // note, and the newest finished video stays on top where it can be watched.
  const shownVideo = videos.find((d) => d.id === videoJobId && d.video?.status === "done" && d.video.url) ?? latestDoneVideo;
  const failedNewestVideo = videos[0]?.video?.status === "failed" ? videos[0] : null;
  const liveViewer = viewer ? (drawings.data?.drawings.find((d) => d.id === viewer.id) ?? viewer) : null;
  // Source thumbnails, rendered from the live documents so edits show at once.
  const sketchThumb = useMemo(
    () => (sheet === "video" ? sketchExportCanvas(sketch, { white: true, images: sketchImages }).toDataURL("image/png") : null),
    [sheet, sketch, sketchImages],
  );
  const pixelThumb = useMemo(
    () => (sheet === "video" ? pixelExportCanvas(pixel).toDataURL("image/png") : null),
    [sheet, pixel],
  );
  const threeThumb = useMemo(
    () => (sheet === "video" && mode === "three" ? screenshotRef.current?.() ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, mode, three],
  );
  const videoSourceInfo = (() => {
    const kind = videoSource.kind;
    if (kind === "sketch" || kind === "pixel" || kind === "three") {
      const m = kind === "sketch" ? sketchMeta : kind === "pixel" ? pixelMeta : threeMeta;
      return {
        title: m.title || defaultTitle(kind),
        thumb: kind === "sketch" ? sketchThumb : kind === "pixel" ? pixelThumb
          : threeThumb ?? drawings.data?.drawings.find((d) => d.id === threeMeta.id)?.imageUrl ?? null,
        empty: modeEmpty(kind),
        note: modeEmpty(kind) ? "这张还是空的，先画一个形象，或者在上面换一个来源。" : "",
      };
    }
    if (kind === "ai") {
      const current = ai.data?.current;
      return {
        title: current?.title ?? "AI图",
        thumb: current?.imageUrl ?? null,
        empty: !current,
        note: current ? "" : "还没有 AI 图，先去 AI图 生成一张。",
      };
    }
    const picked = drawings.data?.drawings.find((d) => d.id === videoSource.id && !d.trashed_at) ?? null;
    return {
      title: picked?.title ?? "我的画",
      thumb: picked?.imageUrl ?? null,
      empty: !picked,
      note: picked ? "" : "在下面选一幅画。",
    };
  })();

  // ---- storage: sizes, favourites, retention, cleanup ----
  const storage = useQuery({
    queryKey: ["storage"],
    queryFn: () => api.getStorage({}),
    // The 信息区 shows the space in use, so this stays on and refreshes gently.
    refetchInterval: 30000,
    staleTime: 15000,
  });
  const retentionMutation = useMutation({
    mutationFn: (days: number) => api.updateRetention({ days }),
    onSuccess: (r) => {
      setRetentionDays(r.retention_days);
      setNotice(r.retention_days ? `临时文件夹保留 ${r.retention_days} 天，收藏的不自动删` : "临时文件夹改成永久保存了");
    },
    onError: () => setNotice("保留天数没存上，请再试一次"),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ["storage"] }); void queryClient.invalidateQueries({ queryKey: ["folders"] }); },
  });

  // ---- export ----
  const threeExportSize = useMemo(
    () => (sheet === "export" && mode === "three" ? sceneSize(three) : { x: 0, y: 0, z: 0 }),
    [sheet, mode, three],
  );
  const openExport = (format: AnyFormat = "png") => {
    if (isEmpty) {
      setNotice("画板还是空的，先画点什么吧");
      return;
    }
    setExportFormat(format);
    setExportName(meta.title || defaultTitle(mode).replace("草稿", "").trim());
    setExportWhite(mode !== "pixel");
    setExportError("");
    setSheet("export");
  };

  const doExport = async (how: "share" | "download") => {
    setExportBusy(true);
    setExportError("");
    try {
      const title = exportName.trim() || "我的画";
      let blob: Blob;
      let ext: string = exportFormat;
      let fallback: string | undefined;
      if (mode === "three") {
        // One size choice, honoured by every format: printing sizes the
        // longest side in millimetres, a game makes one block one metre.
        // STL and 3MF are millimetres, GLB is metres by definition.
        const size = sceneSize(threeRef.current);
        const longest = Math.max(size.x, size.y, size.z) || 1;
        const mmPerUnit = exportSizing === "print" ? Math.max(5, exportMm || 100) / longest : 1000;
        if (exportFormat === "stl") blob = stlBlob(threeRef.current, title, mmPerUnit);
        else if (exportFormat === "3mf") blob = threemfBlob(threeRef.current, title, mmPerUnit);
        else if (exportFormat === "obj") blob = objBlob(threeRef.current, exportSizing === "game" ? 1 : mmPerUnit);
        else if (exportFormat === "glb") blob = glbBlob(threeRef.current, mmPerUnit / 1000);
        else {
          ext = "png";
          const url = screenshotRef.current?.();
          if (!url) throw new Error("3D 截图没做出来，请再试一次。");
          blob = await (await fetch(url)).blob();
        }
      } else {
        const made = await makeExport(
          {
            mode,
            title,
            sketch: sketchRef.current,
            sketchImages: sketchImagesRef.current,
            pixel: pixelRef.current,
            white: exportWhite,
            pixelSize: exportPixelSize,
          },
          exportFormat as ExportFormat,
        );
        blob = made.blob;
        ext = made.ext;
        fallback = made.fallback;
      }
      const name = `${title.replace(/[\\/:*?"<>|]/g, "") || "我的画"}.${ext}`;
      const download = () => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      };
      if (how === "share") {
        const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
        if (navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: name });
            setSheet(null);
            setNotice(fallback ?? `${name} 已经分享出去了`);
            return;
          } catch {
            setSheet(null);
            return;
          }
        }
        download();
        setSheet(null);
        setNotice(fallback ? `${fallback}，这里弹不出分享，已下载 ${name}` : `这里弹不出分享，已下载 ${name}`);
        return;
      }
      download();
      setSheet(null);
      setNotice(fallback ? `${fallback}，已下载 ${name}` : `已下载 ${name}`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "文件没做出来，请再试一次。");
    } finally {
      setExportBusy(false);
    }
  };

  // ---- AI image ----
  const syncAi = (prompt: string, style: AiStyle, size: AiSize) => {
    aiDirtyRef.current = true;
    aiPendingRef.current = { prompt, style, size };
    if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
    aiTimerRef.current = setTimeout(() => void enqueue(flushAi), 250);
  };
  const flushAi = async () => {
    const pending = aiPendingRef.current;
    if (!pending) return;
    aiPendingRef.current = null;
    try {
      await api.updateAiPrompt(pending);
      if (!aiPendingRef.current) aiDirtyRef.current = false;
    } catch {
      aiPendingRef.current = aiPendingRef.current ?? pending;
      aiTimerRef.current = setTimeout(() => void enqueue(flushAi), 1000);
    }
  };
  const generateAi = useMutation({
    mutationFn: async () => {
      const prompt = aiPrompt.trim();
      setAiTaskPrompt(prompt);
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return { ...(await api.generateAiImage({ prompt, style: aiStyle, size: aiSize })), prompt };
    },
    onSuccess: (r) => {
      setAiError("");
      setCompareId(null);
      setInfoFlash({
        id: `ai-done-${r.image.id}`,
        text: infoTaskText("AI 图生成好了", r.prompt, false),
        tone: "done",
        urgent: true,
      });
      setNotice(r.message
        ? `新的一张生成好了。${r.message}`
        : "新的一张生成好了，前面的都在下方历史里，没有被覆盖");
      // 单向联动开着: the new picture goes straight to 涂画; a sketch
      // layer only; just its old content is filed first, no popup.
      if (aiLinkRef.current) {
        aiToSketchRef.current({ image: r.image, mode: "draw", goToSketch: false, source: "link" });
      }
    },
    onError: (e) => setAiError(e instanceof Error ? e.message : "AI 图片没生成出来，提示词已经保存，请稍后再试。"),
    onSettled: () => {
      aiDirtyRef.current = false;
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      invalidate();
    },
  });
  // The current words are captured in the mutation variables at the
  // click itself: onMutate changes the screen optimistically before the
  // request runs, so reading state inside mutationFn would file the
  // picked record's prompt (or an empty one) as the "previous" content.
  const clearAi = useMutation({
    mutationFn: async (current: { prompt: string; style: AiStyle; size: AiSize }) => {
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return api.clearAiPrompt({ current });
    },
    onMutate: (current) => {
      // Prompt and picture leave together, at once: leaving the old effect
      // on screen until the next poll would look like the clear did half
      // the job. History is untouched, in the cache and on the server.
      const previous = queryClient.getQueryData<AiState>(["ai"]);
      const prompt = current.prompt;
      aiDirtyRef.current = true;
      setAiPrompt("");
      setCompareId(null);
      setAiError("");
      queryClient.setQueryData<AiState>(["ai"], (old) => (old ? { ...old, prompt: "", current: null } : old));
      return { previous, prompt };
    },
    onSuccess: (r) => {
      aiDirtyRef.current = false;
      setNotice(r.message
        ? `提示词和当前效果都清空了。${r.message}`
        : "提示词和当前效果都清空了，生成过的图还在下方历史里");
    },
    onError: (_e, _v, context) => {
      aiDirtyRef.current = false;
      if (context?.previous) queryClient.setQueryData<AiState>(["ai"], context.previous);
      if (context) setAiPrompt(context.prompt);
      setAiError("没清空成，请再点一次「清空提示词」。");
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["ai"] }),
  });
  const restoreAi = useMutation({
    mutationFn: async ({ id, current }: { id: number; current: { prompt: string; style: AiStyle; size: AiSize } }) => {
      if (aiTimerRef.current) clearTimeout(aiTimerRef.current);
      aiPendingRef.current = null;
      await syncChain.current;
      return api.restoreAiVersion({ id, current });
    },
    onMutate: ({ id, current }) => {
      const previous = queryClient.getQueryData<AiState>(["ai"]);
      const image = previous?.history.find((h) => h.id === id);
      const prompt = current.prompt;
      if (previous && image) {
        aiDirtyRef.current = true;
        setAiPrompt(image.prompt);
        if (["pixel", "product", "three", "illustration"].includes(image.style)) setAiStyle(image.style as AiStyle);
        if (["square", "portrait", "landscape"].includes(image.size)) setAiSize(image.size as AiSize);
        setCompareId(null);
        setAiError("");
        queryClient.setQueryData<AiState>(["ai"], {
          ...previous,
          prompt: image.prompt,
          style: image.style,
          size: image.size,
          current: image,
        });
      }
      return { previous, prompt, current };
    },
    onSuccess: (r) => {
      aiDirtyRef.current = false;
      setNotice(r.message
        ? `已选中这一条，提示词也跟着回来了。${r.message}`
        : "已选中这一条，提示词也跟着回来了");
      if (aiLinkRef.current && r.image.imageUrl) {
        aiToSketchRef.current({ image: r.image, mode: "draw", goToSketch: false, source: "link" });
      }
    },
    onError: (_e, _v, context) => {
      aiDirtyRef.current = false;
      if (context?.previous) queryClient.setQueryData<AiState>(["ai"], context.previous);
      if (context) {
        setAiPrompt(context.prompt);
        setAiStyle(context.current.style);
        setAiSize(context.current.size);
      }
      setAiError("这一条没选上，当前内容没有变，请再试一次。");
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["ai"] }),
  });
  const aiPromptTrimmed = aiPrompt.trim();
  const sameAiCount = aiPromptTrimmed
    ? (ai.data?.history.filter((h) => !h.saved_current && h.prompt === aiPromptTrimmed && h.style === aiStyle && h.size === aiSize).length ?? 0)
    : 0;
  const aiGenerateLabel = generateAi.isPending
    ? "Sunny 正在生成，稍等一下…"
    : sameAiCount
      ? "同一提示词再生成一张"
      : "AI 生成";

  // Every AI history record is the generated picture and the prompt it
  // was made from together (style, size and time ride along), so the
  // same prompt drawn again is another record with its own picture.
  // Picking one needs no popup: the server first files the current
  // prompt/style/size/picture in the 临时文件夹 as its own AI history
  // record (un-generated edits included), then the picked record becomes
  // current at once. Only the record already current in full is a no-op.
  const aiHistoryState = (image: AiImage) => ({
    alreadyCurrent: ai.data?.current?.id === image.id
      && aiPrompt.trim() === image.prompt.trim()
      && aiStyle === image.style && aiSize === image.size,
  });
  const aiCurrentNow = () => ({ prompt: aiPrompt, style: aiStyle, size: aiSize });
  const chooseAiHistory = (image: AiImage) => {
    if (aiHistoryState(image).alreadyCurrent) return;
    setAiError("");
    restoreAi.mutate({ id: image.id, current: aiCurrentNow() });
  };

  /** An AI图 or photo arrives as a real layer at the very bottom. Tracing
   *  keeps a drawing layer selected above it; 继续画 selects the picture
   *  layer itself, so the pen and eraser work on it straight away. */
  const putImageLayer = (drawingId: number, opacity: number, trace: boolean) => {
    const doc = sketchRef.current;
    const existing = doc.layers.find((l) => l.image?.drawingId === drawingId);
    if (!existing && doc.layers.length >= MAX_SKETCH_LAYERS) {
      setNotice(`已经 ${MAX_SKETCH_LAYERS} 层了，先删掉一层再放图进来`);
      return null;
    }
    const rest = doc.layers.filter((l) => l.id !== existing?.id);
    const layer = existing
      ? { ...existing, visible: true, opacity }
      : newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name), "底图"), {
          opacity,
          image: { drawingId, x: doc.originX, y: doc.originY, width: doc.width, height: doc.height },
        });
    let layers = [layer, ...rest];
    let current = layer;
    if (trace) {
      const was = currentSketchLayer(doc);
      const drawing = (was.id !== layer.id && !was.image ? rest.find((l) => l.id === was.id) : undefined)
        ?? [...rest].reverse().find((l) => !l.image);
      if (drawing) current = drawing;
      else if (layers.length < MAX_SKETCH_LAYERS) {
        current = newSketchLayer(uniqueLayerName(layers.map((l) => l.name)));
        layers = [...layers, current];
      }
    }
    if (!sketchImagesRef.current.has(drawingId)) sketchImagesPendingSaveRef.current.add(drawingId);
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: current.id });
    return { layer, current };
  };
  /** The sketch the server just filed and rewrote (linkage or 描摹),
   *  read back with its undo stack instead of waiting for a heartbeat. */
  const refreshSketchFromServer = async (id: number) => {
    const [{ drawing }, history] = await Promise.all([
      api.getDrawing({ id }),
      api.getUndoHistory({ id }).catch(() => null),
    ]);
    if (drawing) applyDrawing(drawing, { activate: false, history: history ?? undefined });
  };
  /** Linkage runs on the server, so the sketch this screen is holding has
   *  to be the saved one first — never file an older copy as the history
   *  and then let a late autosave write over the linked one. */
  const sketchSavedForLink = async () => {
    if (metaRefs.current.sketch.id == null && !sketchIsEmpty(sketchRef.current)) scheduleAutosave("sketch");
    await runAutosave("sketch");
    return !autosaveDirty.current.sketch;
  };
  // AI图 → 涂画, the only direction this linkage runs. The switch, a new
  // generation, a picked history record and the two hand buttons all come
  // through here. No popup: the server files a sketch with anything in
  // it in the 临时文件夹 first, then puts the picture in the chosen
  // layer, even if this screen was behind another device's strokes.
  const runAiToSketch = async (transfer: AiSketchTransfer) => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    const failed = (text: string) => {
      setAiLinkMsg(text);
      setNotice(text);
    };
    try {
      if (!(await sketchSavedForLink())) {
        failed("涂画还没保存上，先不导 AI图过去，正在重试。等上面显示保存好再试一次。");
        return;
      }
      const r = await api.putAiOnSketch({
        id: transfer.image.id, mode: transfer.mode,
        ...(transfer.layerId !== undefined ? { layerId: transfer.layerId } : {}),
      });
      if (!r.ok) {
        failed(r.message || "AI 图没导到涂画，涂画原来的内容一点没动，请再试一次。");
        return;
      }
      if (!sketchImagesRef.current.has(transfer.image.id)) {
        sketchImagesPendingSaveRef.current.add(transfer.image.id);
      }
      if (r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      clearSketchSelection();
      setTextAt(null);
      setAiLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      if (transfer.goToSketch) {
        switchMode("sketch");
        setSheet(null);
      }
    } catch (e) {
      failed(e instanceof Error ? e.message : "AI 图没导到涂画，涂画原来的内容一点没动，请再试一次。");
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
  };
  const requestAiToSketch = (transfer: AiSketchTransfer) => {
    if (aiLinkBusyRef.current) return;
    if (curvePtsRef.current.length > 0) {
      const text = "涂画里还有没画完的曲线，先回涂画画完或取消，再联动 AI图；这次一点没动。";
      setAiLinkMsg(text);
      setNotice(text);
      return;
    }
    // No local guess: the server holds the saved sketch and layer
    // setting, files just the replaced layer's old content if any,
    // and answers done or already there.
    void runAiToSketch(transfer);
  };
  aiToSketchRef.current = requestAiToSketch;
  const putAiOnBoard = (image: AiImage, mode: "draw" | "trace") =>
    requestAiToSketch({ image, mode, goToSketch: true, source: "manual" });
  const toggleAiLink = async () => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    let current: AiImage | null = null;
    try {
      const r = await api.setAiLink({ on: !aiLinkRef.current });
      setAiLink(r.ai_link);
      setPhotoLink(r.photo_link);
      setAiLinkMsg(r.ai_link && !ai.data?.current?.imageUrl
        ? `${r.message}。还没有 AI 图片，生成一张就会导到涂画所选图层`
        : r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      current = r.ai_link && ai.data?.current?.imageUrl ? ai.data.current : null;
    } catch (e) {
      const text = e instanceof Error ? e.message : "开关没拨成，AI图和涂画都还是原来的样子，再试一次。";
      setAiLinkMsg(text);
      setNotice(text);
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
    // Turning it on sends the picture already current down the same
    // direct road as every other transfer.
    if (current) requestAiToSketch({ image: current, mode: "draw", goToSketch: false, source: "link" });
  };
  const changeAiLinkLayer = async (layerId: string | null) => {
    if (aiLinkBusyRef.current) return;
    aiLinkBusyRef.current = true;
    setAiLinkBusy(true);
    let transfer: AiSketchTransfer | null = null;
    try {
      if (!(await sketchSavedForLink())) {
        const text = "涂画还没保存上，联动图层先不动，等上面显示保存好再选。";
        setAiLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setAiLinkLayer({ layerId });
      setAiLinkLayerId(r.ai_link_layer_id);
      setAiLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["ai"] });
      const current = ai.data?.current ?? null;
      if (aiLinkRef.current && current?.imageUrl) {
        transfer = { image: current, mode: "draw", goToSketch: false, source: "link", layerId: r.ai_link_layer_id };
      }
    } catch (e) {
      const text = e instanceof Error ? e.message : "联动图层没选成，AI图和涂画都还是原来的样子，再试一次。";
      setAiLinkMsg(text);
      setNotice(text);
    } finally {
      aiLinkBusyRef.current = false;
      setAiLinkBusy(false);
    }
    // On, the current picture follows the new choice at once; the old
    // layer's old content is filed first, no popup.
    if (transfer) requestAiToSketch(transfer);
  };
  const togglePhotoLink = async () => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        const text = "涂画还没保存上，开关先不动，等上面显示保存好再拨。";
        setPhotoLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setPhotoLink({ on: !photoLinkRef.current });
      setPhotoLink(r.photo_link);
      setAiLink(r.ai_link);
      if (r.link.changed && r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      handlePhotoLinkResult(r.link);
      setPhotoLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["photo"] });
    } catch (e) {
      const text = e instanceof Error ? e.message : "开关没拨成，涂画和照片都还是原来的样子，再试一次。";
      setPhotoLinkMsg(text);
      setNotice(text);
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };
  const changePhotoLinkLayer = async (layerId: string | null) => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        const text = "涂画还没保存上，联动图层先不动，等上面显示保存好再选。";
        setPhotoLinkMsg(text);
        setNotice(text);
        return;
      }
      const r = await api.setPhotoLinkLayer({ layerId });
      setPhotoLinkLayerId(r.photo_link_layer_id);
      if (r.link.changed && r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      handlePhotoLinkResult(r.link);
      setPhotoLinkMsg(r.message);
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["photo"] });
    } catch (e) {
      const text = e instanceof Error ? e.message : "联动图层没选成，照片和涂画都还是原来的样子，再试一次。";
      setPhotoLinkMsg(text);
      setNotice(text);
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };
  /** 涂画描摹 by hand: the same server path as linkage, so the sketch as
   *  it was goes to the 临时文件夹 first and can be picked back. */
  const tracePhoto = async (id: number, edit = false) => {
    if (photoLinkBusyRef.current) return;
    photoLinkBusyRef.current = true;
    setPhotoLinkBusy(true);
    try {
      if (!(await sketchSavedForLink())) {
        setPhotoLinkMsg(`涂画还没保存上，先等上面显示保存好再点「${edit ? "去涂画区编辑当前照片" : "涂画描摹"}」。`);
        return;
      }
      // Editing follows the switch: on, the linked photo itself in its
      // chosen layer; off, the same hand 描摹 road, never a hidden link.
      const r = await api.putPhotoOnSketch({ id, mode: edit && photoLinkRef.current ? "link" : "trace" });
      handlePhotoLinkResult(r.link);
      if (!r.link.changed && r.link.message) {
        setPhotoLinkMsg(r.link.message);
        return;
      }
      if (r.sketch_id != null) await refreshSketchFromServer(r.sketch_id);
      switchMode("sketch");
      setSheet(null);
      const text = r.link.message || (edit
        ? "这张照片已经在涂画所选图层里了，画线、形状、文字和橡皮都在这里用"
        : "这张照片已经在涂画所选图层里了，照着描吧");
      setPhotoLinkMsg(text);
      setNotice(text);
      void queryClient.invalidateQueries({ queryKey: ["drawings"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
    } catch (e) {
      setPhotoLinkMsg(e instanceof Error ? e.message : "照片没放过去，涂画还是原来的样子，再试一次。");
    } finally {
      photoLinkBusyRef.current = false;
      setPhotoLinkBusy(false);
    }
  };

  /** 导入 in 涂画: the file is decoded on this device, stored as a real
   *  image work without stealing 照片区's current photo, then put at the
   *  bottom as a 底图 layer with the drawing layer still selected. */
  const importSketchImage = async (file: File) => {
    const ext = (file.name.split(".").pop() ?? "").toLowerCase();
    if (ext === "pdf" || file.type === "application/pdf") {
      setNotice("PDF 不能直接变成画板图层：先把那一页导出或截图成 PNG/JPG，再点导入");
      return;
    }
    if (["pptx", "ppt"].includes(ext)) {
      setNotice("PPTX 是演示文稿，不能直接导入画板：先把那一页导出或截图成 PNG/JPG，再点导入");
      return;
    }
    setImportBusy(true);
    try {
      const { decodeImageFile, encodeImageCanvas } = await import("./PhotoBoard");
      const canvas = await decodeImageFile(file);
      const enc = encodeImageCanvas(canvas);
      const format = (ext.toUpperCase() || file.type.split("/")[1]?.toUpperCase() || "图片");
      const title = (file.name.replace(/\.[^.]+$/, "") || "导入的图片").slice(0, 80);
      const uploaded = await api.uploadPhoto({
        title,
        document: JSON.stringify({
          kind: "photo", width: canvas.width, height: canvas.height,
          originalName: file.name, originalFormat: format, storedFormat: enc.stored,
          editLog: ["涂画导入"], sunnyStatus: "idle",
        }),
        imageBase64: enc.imageBase64,
        mimeType: enc.mimeType,
        openInPhoto: false,
      });
      await cacheSketchImage(uploaded.photo.id, `data:${enc.mimeType};base64,${enc.imageBase64}`);
      const put = putImageLayer(uploaded.photo.id, 1, true);
      if (!put) return;
      setDrawerOpen(false);
      void invalidate();
      setNotice(ext === "gif"
        ? `GIF 取第一帧导入成「${put.layer.name}」底图层了，现在画的是「${put.current.name}」`
        : `${format} 导入成「${put.layer.name}」底图层了，现在画的是「${put.current.name}」；想抓图里一块，先在图层里选中底图层`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "这张图没导入成，请换 PNG 或 JPG 再试");
    } finally {
      setImportBusy(false);
    }
  };

  const aiToPixel = (image: AiImage) => {
    if (!image.imageUrl) return;
    const img = new Image();
    img.onload = async () => {
      const size = convertSize;
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      const cells = Array.from({ length: size * size }, (_, i) => {
        if ((data[i * 4 + 3] ?? 255) < 128) return null;
        return `#${[data[i * 4] ?? 0, data[i * 4 + 1] ?? 0, data[i * 4 + 2] ?? 0]
          .map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      });
      await runAutosave("pixel");
      if (autosaveDirty.current.pixel) {
        setAiError("像素2D还没保存上，正在重试，保存好再转。");
        return;
      }
      autosaveTokens.current.pixel += 1;
      setMeta("pixel", { id: null, title: `${image.title} 像素版`.slice(0, 60) });
      commitPixel(normalizePixelDoc({ size, cells }));
      switchMode("pixel");
      setSheet(null);
      setNotice(`转成 ${size}×${size} 像素2D了，接着改吧`);
    };
    img.onerror = () => setAiError("这张图读不出来，没能转成像素2D。");
    img.src = image.imageUrl;
  };

  const addObject = (type: SceneObject["type"]) => {
    const object: SceneObject = {
      id: uid(),
      type,
      x: ((threeRef.current.objects.length % 5) - 2) * 1.6,
      y: type === "box" ? 0.6 : type === "sphere" ? 0.7 : 0.75,
      z: 0,
      scale: 1,
      color,
    };
    commitThree({ ...threeRef.current, objects: [...threeRef.current.objects.slice(-39), object] });
    setSelectedObject(object.id);
  };
  const patchObject = (patch: Partial<SceneObject>) => {
    if (!selectedObject) return;
    commitThree({
      ...threeRef.current,
      objects: threeRef.current.objects.map((o) => o.id === selectedObject ? { ...o, ...patch } : o),
    });
  };
  const currentObject = three.objects.find((o) => o.id === selectedObject) ?? null;

  // ---- 像素3D <-> 3D: one scene, blocks and smooth things kept side by side ----
  const threeView = shownView(three);
  // 像素3D counts blocks; the smooth 3D side is a continuous mesh whose
  // vertex coordinates are stored to 0.001 of a block, so its readout
  // shows the same room at that real precision (32 blocks = 32000 steps).
  const threePrecision = threePrecisionSteps(three.space);
  useEffect(() => {
    if (threeTool !== "select") setSelectionMoving(false);
    if (!threeSelection) return;
    if (threeSelection.kind === "voxels") {
      if (threeView !== "voxel") { setThreeSelection(null); setSelectionMoving(false); return; }
      const standing = new Set(three.voxels.map((v) => `${v.x},${v.y},${v.z}`));
      const cells = threeSelection.cells.filter((c) => standing.has(`${c.x},${c.y},${c.z}`));
      if (cells.length !== threeSelection.cells.length) {
        setThreeSelection(cells.length ? { kind: "voxels", cells } : null);
        if (!cells.length) setSelectionMoving(false);
      }
    } else {
      if (threeView === "voxel") { setThreeSelection(null); setSelectionMoving(false); return; }
      const ids = threeSelection.ids.filter((id) => three.objects.some((o) => o.id === id));
      if (ids.length !== threeSelection.ids.length) {
        setThreeSelection(ids.length ? { kind: "objects", ids } : null);
        if (!ids.length) setSelectionMoving(false);
      }
    }
  }, [three, threeSelection, threeTool, threeView]);
  const selectionCount = threeSelection?.kind === "voxels" ? threeSelection.cells.length : threeSelection?.kind === "objects" ? threeSelection.ids.length : 0;
  const chooseSelectionMultiple = (multiple: boolean) => {
    setSelectionMultiple(multiple);
    setSelectionMoving(false);
    if (!multiple && threeSelection?.kind === "voxels" && threeSelection.cells.length > 1) {
      const last = threeSelection.cells[threeSelection.cells.length - 1];
      setThreeSelection(last ? { kind: "voxels", cells: [last] } : null);
    }
    if (!multiple && threeSelection?.kind === "objects" && threeSelection.ids.length > 1) {
      const last = threeSelection.ids[threeSelection.ids.length - 1];
      setThreeSelection(last ? { kind: "objects", ids: [last] } : null);
    }
  };
  const recolourSelection = () => {
    if (!threeSelection) return;
    const doc = threeRef.current;
    if (threeSelection.kind === "voxels") {
      const selected = new Set(threeSelection.cells.map((c) => `${c.x},${c.y},${c.z}`));
      commitThree({ ...doc, voxels: doc.voxels.map((v) => (selected.has(`${v.x},${v.y},${v.z}`) ? { x: v.x, y: v.y, z: v.z, color } : v)) });
      setNotice(`选中的 ${selectionCount} 块换成当前颜色了，点撤销能回去`);
    } else {
      commitThree({ ...doc, objects: doc.objects.map((o) => (threeSelection.ids.includes(o.id) ? { ...o, color } : o)) });
      setNotice(`选中的 ${selectionCount} 个物体换成当前颜色了，点撤销能回去`);
    }
    setSelectionMoving(false);
  };
  const deleteSelection = () => {
    if (!threeSelection) return;
    const doc = threeRef.current;
    if (threeSelection.kind === "voxels") {
      const selected = new Set(threeSelection.cells.map((c) => `${c.x},${c.y},${c.z}`));
      commitThree({ ...doc, voxels: doc.voxels.filter((v) => !selected.has(`${v.x},${v.y},${v.z}`)) });
      setNotice(`选中的 ${selectionCount} 块删掉了，点撤销能整组找回来`);
    } else {
      commitThree({ ...doc, objects: doc.objects.filter((o) => !threeSelection.ids.includes(o.id)) });
      if (selectedObject && threeSelection.ids.includes(selectedObject)) setSelectedObject(null);
      setNotice(`选中的 ${selectionCount} 个物体删掉了，点撤销能整组找回来`);
    }
    setThreeSelection(null);
    setSelectionMoving(false);
  };
  const setThreeView = (view: ThreeDoc["view"]) => {
    if (threeRef.current.view === view) return;
    setThree({ ...threeRef.current, view });
    scheduleAutosave("three");
  };
  const smoothNow = () => {
    const doc = threeRef.current;
    if (!doc.voxels.length) {
      setNotice("还没有方块，先在像素3D搭一个东西");
      return;
    }
    const smooth = smoothVoxels(doc.voxels);
    if (!smooth) {
      setNotice("这堆方块没平滑出来，再搭几块试试");
      return;
    }
    commitThree({ ...doc, smooth, view: "smooth" });
    setThreeTool("rotate");
    setNotice("平滑成现实物品了。方块还留着，切回像素3D就在");
  };
  const voxelizeModelNow = (resolution = voxelRes) => {
    const doc = threeRef.current;
    if (!doc.model) {
      setNotice("3D 里还没有模型，先放入耳机支架或导入一个 STL");
      return;
    }
    const voxels = voxelizeMesh(placedModelMesh(doc.model), resolution, doc.model.color);
    if (!voxels.length) {
      setNotice("这个模型没体素化出来");
      return;
    }
    commitThree({ ...doc, voxels, voxelsFromModel: true, view: "voxel" });
    setThreeTool("voxel");
    setNotice(`${doc.model.name} 变成 ${voxels.length} 个方块了，原模型还留着，一块一块改吧`);
  };
  // Apply the one pending 联动 update: the side edited last wins. A block
  // work that did not come from the model is never overwritten by the model.
  const applyPendingSync = (doc: ThreeDoc): ThreeDoc => {
    if (!doc.syncViews || !doc.syncPending) return doc;
    if (doc.syncPending === "smooth") {
      const smooth = doc.voxels.length ? smoothVoxels(doc.voxels) : null;
      return { ...doc, smooth: doc.voxels.length ? smooth ?? doc.smooth : null, syncPending: null };
    }
    if (doc.model && (doc.voxelsFromModel || !doc.voxels.length)) {
      const voxels = voxelizeMesh(placedModelMesh(doc.model), voxelRes, doc.model.color);
      if (voxels.length) return { ...doc, voxels, voxelsFromModel: true, smooth: null, syncPending: null };
    }
    return { ...doc, syncPending: null };
  };
  const syncThreeNow = () => {
    const synced = applyPendingSync(threeRef.current);
    if (synced !== threeRef.current) commitThree(synced, { linked: false });
    return threeRef.current;
  };
  const toggleSyncViews = () => {
    const doc = threeRef.current;
    if (doc.syncViews) {
      setThree({ ...doc, syncViews: false });
      scheduleAutosave("three");
      setNotice("联动关了。两边各改各的，改一边另一边保持不变");
      return;
    }
    // Turning it back on catches the other side up with the last edit;
    // that catch-up is one undoable step, never a silent loss.
    const synced = applyPendingSync({ ...doc, syncViews: true });
    if (synced.syncPending !== doc.syncPending || synced.voxels !== doc.voxels || synced.smooth !== doc.smooth) {
      commitThree(synced, { linked: false });
    } else {
      setThree(synced);
      scheduleAutosave("three");
    }
    setNotice("联动开了。改哪边，另一边跟着变");
  };
  const showPixel3d = () => {
    switchMode("three");
    if (threeTool === "line" || threeTool === "object") setThreeTool("voxel");
    const doc = syncThreeNow();
    if (doc.syncViews && !doc.voxels.length && doc.model) voxelizeModelNow();
    else setThreeView("voxel");
  };
  const showSmooth3d = () => {
    switchMode("three");
    if (threeTool === "voxel" || threeTool === "erase" || threeTool === "paint") setThreeTool("rotate");
    const doc = syncThreeNow();
    if (shownView(doc) !== "voxel") return;
    if (doc.smooth) setThreeView("smooth");
    else if (doc.syncViews && doc.voxels.length) smoothNow();
    else if (doc.model) setThreeView("model");
    else setThreeView("smooth");
  };
  const placeEarphone = () => {
    const model: SceneModel = {
      kind: "earphone", name: EARPHONE_NAME,
      x: 0, y: 0, z: 0, scale: 1, rotY: 0, tilt: false, color: "#3a4356",
    };
    commitThree({ ...threeRef.current, model, view: "model" });
    setThreeTool("rotate");
    setCameraReset(cameraReset + 1);
    setNotice("耳机支架放进 3D 了，拖动转着看；跟 Sunny 说改哪里，或体素化了自己一块一块改");
  };
  const patchModel = (patch: Partial<SceneModel>) => {
    const doc = threeRef.current;
    if (!doc.model) return;
    commitThree({ ...doc, model: { ...doc.model, ...patch } });
  };
  const importStl = async (file: File) => {
    setThreeBusy("正在读模型…");
    try {
      const mesh = parseStl(await file.arrayBuffer());
      const model: SceneModel = {
        kind: "mesh", name: file.name.replace(/\.stl$/i, "").slice(0, 60) || "导入的模型", mesh,
        x: 0, y: 0, z: 0, scale: 1, rotY: 0, tilt: false, color: "#8a97a8",
      };
      commitThree({ ...threeRef.current, model, view: "model" });
      setThreeTool("rotate");
      setNotice(`${model.name} 放进 3D 了，能转着看，也能体素化成像素风格`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "这个模型没读进来");
    } finally {
      setThreeBusy("");
    }
  };
  const photoToVoxels = async (src: string) => {
    setThreeBusy("正在把照片变成方块…");
    try {
      const voxels = await voxelizeImage(src, voxelRes);
      if (!voxels.length) {
        setNotice("这张图里没找到能变方块的东西");
        return;
      }
      commitThree({ ...threeRef.current, voxels, voxelsFromModel: false, view: "voxel" });
      setThreeTool("voxel");
      setNotice(`照片变成 ${voxels.length} 个方块了，是正面，背面自己往上搭`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "这张图没变出来");
    } finally {
      setThreeBusy("");
    }
  };
  const copyTopLayer = () => {
    const doc = threeRef.current;
    if (!doc.voxels.length) return;
    const top = Math.max(...doc.voxels.map((v) => v.y));
    if (top >= doc.space.height - 1) {
      setNotice("已经搭到当前高度了，点「加高度」就能继续往上复制");
      return;
    }
    const layer = doc.voxels.filter((v) => v.y === top).map((v) => ({ ...v, y: top + 1 }));
    if (doc.voxels.length + layer.length > MAX_VOXELS) {
      setNotice(`最多 ${MAX_VOXELS} 个方块，这样手机不卡`);
      return;
    }
    commitThree({ ...doc, voxels: [...doc.voxels, ...layer] });
    setNotice("最上面一层又复制了一层");
  };

  // Growing a board is a project-content edit, so it autosaves, syncs to
  // every device and can be undone. It deliberately does not touch this
  // screen's pan/zoom or camera, or any other device's temporary view.
  const expandSketchNow = () => {
    const next = expandSketch(sketchRef.current);
    if (next === sketchRef.current) {
      setNotice(`涂画已经扩到最大 ${MAX_SKETCH_W}×${MAX_SKETCH_H} 了，再大手机会卡`);
      return;
    }
    commitSketch(next);
    setNotice(`画纸四周都加好了，现在 ${next.width}×${next.height}；原来的画坐标和位置都没动`);
  };
  const expandPixelNow = () => {
    const next = expandPixel(pixelRef.current);
    if (next === pixelRef.current) {
      setNotice(`像素2D已经扩到最大 ${MAX_PIXEL_SIZE}×${MAX_PIXEL_SIZE} 格了，再大手机会卡`);
      return;
    }
    commitPixel(next);
    setNotice(`四周都加了格子，现在 ${next.size}×${next.size} 格；所有帧和图层原来的画都留在中间`);
  };
  const expandThreeFloor = () => {
    const doc = threeRef.current;
    const margin = Math.min(
      FLOOR_EXPAND,
      Math.floor((MAX_SPACE - doc.space.width) / 2),
      Math.floor((MAX_SPACE - doc.space.depth) / 2),
    );
    if (margin <= 0) {
      setNotice(`地板已经扩到最大 ${MAX_SPACE}×${MAX_SPACE} 格了`);
      return;
    }
    const space = { ...doc.space, width: doc.space.width + margin * 2, depth: doc.space.depth + margin * 2 };
    commitThree({ ...doc, space }, { linked: false });
    setNotice(`地板四周都扩好了，现在 ${space.width}×${space.depth}×${space.height} 格（长×宽×高）；方块和模型都没动`);
  };
  const expandThreeHeight = () => {
    const doc = threeRef.current;
    if (doc.space.height >= MAX_SPACE) {
      setNotice(`高度已经加到最大 ${MAX_SPACE} 格了`);
      return;
    }
    const space = { ...doc.space, height: Math.min(MAX_SPACE, doc.space.height + HEIGHT_EXPAND) };
    commitThree({ ...doc, space }, { linked: false });
    setNotice(`高度加好了，现在 ${space.width}×${space.depth}×${space.height} 格（长×宽×高）；方块和模型都没动`);
  };

  const hint =
    mode === "sketch"
      ? sketchTool === "select" && sketchSelectionMoving
        ? "按住橙色选区里面拖，松手整块落位"
        : sketchTool === "select" && sketchSelectKind === "lasso"
          ? "套索：绕着要抓的东西画一圈，松手闭合"
          : sketchTool === "curve"
        ? ["曲线：点一下起点", "再点一下弯过去的地方", "最后点一下终点"][curvePts.length] ?? ""
        : (SKETCH_TOOLS.find((t) => t.id === sketchTool)?.hint ?? "")
      : mode === "pixel"
        ? (PIXEL_HINTS[pixelTool] ?? PIXEL_TOOLS.find((t) => t.id === pixelTool)?.hint ?? "")
        : threeTool === "select" && selectionMoving
          ? "按住已选中的拖动，松手落位；红色放不下"
          : threeTool === "select" && selectionMultiple
            ? "多选：点选增减，拖框圈一堆；选好再操作"
            : (THREE_TOOLS.find((t) => t.id === threeTool)?.hint ?? "");

  const aspect = mode === "sketch" ? sketch.width / sketch.height : 1;
  const availW = Math.max(200, box.w - (isLarge ? 16 : 4));
  const availH = Math.max(200, box.h - (isLarge ? 16 : 4));
  const canvasW = Math.min(availW, availH * aspect);
  const canvasH = canvasW / aspect;

  // 清空并恢复默认, one per area: one tap instead of clearing layer by
  // layer, but the old work is never deleted on the spot. Non-empty
  // content is first autosaved whole and put in 素材管理's 临时文件夹
  // (its own row, title, layers/frames/scene, tags, favourite and undo
  // history intact, retention counted from now — seven days by default,
  // longer if moved into another folder or favourited); only when that
  // has succeeded does a fresh blank work open, sized from the board
  // area this device is giving the canvas now. Continuing to draw the
  // new one can therefore never lose the old one, and 撤销 on the new
  // work still steps back to the previous document as well. An empty
  // area simply re-sizes in place, filing no blank work away. Other
  // works, the tools, the colour and the 联动 switch are not touched;
  // only this screen's own pan/zoom or camera goes back to the whole board.
  const resetArea = mode === "sketch" ? "涂画" : mode === "pixel" ? "像素2D" : threeView === "voxel" ? "像素3D" : "3D";
  const resetKey = mode === "three" ? `three-${threeView === "voxel" ? "voxel" : "smooth"}` : mode;
  // One dialog for every way in, in all four areas — 初始化 in the upper
  // toolbar row or the toolbox, 清空并恢复默认 under the size row. It never
  // sends the user back into the 工具 interface: on a phone the drawer
  // gets out of the way first (it is an overlay, so the board area the
  // fresh size is measured from does not move), the dialog pops up over
  // the canvas, and either choice lands on the canvas with no 收起 step
  // left to do. A large screen keeps its side panels — the canvas is
  // already in reach beside them, and closing one would move the very
  // board area being measured.
  const openResetConfirm = () => {
    if (!isLarge) setDrawerOpen(false);
    setResetError("");
    setResetConfirming(resetKey);
  };
  const closeResetConfirm = () => { setResetConfirming(null); setResetError(""); };
  const commonArea: CommonArea = mode === "sketch" ? "sketch" : mode === "pixel" ? "pixel" : threeView === "voxel" ? "pixel3d" : "smooth3d";
  const areaToolList: { id: string; label: string; icon: string }[] =
    commonArea === "sketch" ? SKETCH_TOOLS : commonArea === "pixel" ? [...PIXEL_TOOLS, { id: "dither", label: "抖动", icon: "fill" }, { id: "replace", label: "换色", icon: "picker" }] : commonArea === "pixel3d" ? PIXEL3D_TOOLS : SMOOTH3D_TOOLS;
  // The little box only: ticking puts the tool/function into the upper
  // toolbar row, unticking takes it out. It never runs the tool — using
  // it is the name beside the box, ticked or not.
  const toggleCommonTool = (id: string, label: string) => {
    const picked = commonTools[commonArea];
    if (picked.includes(id)) {
      if (picked.length <= 1) { setNotice("「用户自选工具栏」至少留一个"); return; }
      setCommonTools({ ...commonTools, [commonArea]: picked.filter((v) => v !== id) });
      setNotice(`${label}已从上面那条「用户自选工具栏」拿掉，工具箱里点名字照样能用`);
    } else {
      // No cap: past six the row simply scrolls sideways, leftmost six first.
      setCommonTools({ ...commonTools, [commonArea]: [...picked, id] });
      setNotice(picked.length >= COMMON_TOOL_VISIBLE
        ? `${label}已放进「用户自选工具栏」，那一行左右滑动能看到更多`
        : `${label}已放进上面那条「用户自选工具栏」`);
    }
  };
  const activeCommonTool = mode === "sketch" ? sketchTool : mode === "pixel" ? pixelTool : threeTool;
  // The toolbox is the home of every tool and function: as much as fits
  // lives in the popup, tappable directly there, and any tool added
  // later goes into the popup first and only reaches the upper row when
  // the user picks it. Everything the user can pick into the upper row: this area's tools
  // plus the toolbox functions people reach for while working. The
  // defaults are tools; picking is theirs and is remembered.
  const commonFunctions: { id: string; label: string; icon: string; active?: boolean; run: () => void }[] = [
    ...(commonArea === "sketch" ? [
      { id: "fn:width", label: "线宽", icon: "line", run: () => {
        const i = WIDTHS.findIndex((w) => w.v === width);
        const next = WIDTHS[(i + 1) % WIDTHS.length] ?? { v: 8, label: "中" };
        setWidth(next.v); setNotice(`线宽换成${next.label}了`);
      } },
      { id: "fn:solid", label: "实心", icon: "rect", active: filled, run: () => setFilled(!filled) },
      { id: "fn:fit", label: "看整张", icon: "select", run: () => setSketchView({ scale: 1, x: 0, y: 0 }) },
      { id: "fn:expand", label: "扩充", icon: "move", run: expandSketchNow },
    ] : commonArea === "pixel" ? [
      { id: "fn:fit", label: "看整张", icon: "select", run: () => setView({ scale: 1, x: 0, y: 0 }) },
      { id: "fn:expand", label: "扩充", icon: "move", run: expandPixelNow },
      { id: "fn:toolbox", label: "工具箱", icon: "tools", run: () => { setDrawerOpen(false); setSheet("pixelTools"); } },
    ] : [
      { id: "fn:camera", label: "复位", icon: "rotate", run: () => setCameraReset(cameraReset + 1) },
      { id: "fn:floor", label: "扩地板", icon: "move", run: expandThreeFloor },
      { id: "fn:height", label: "加高度", icon: "arrow", run: expandThreeHeight },
      ...(commonArea === "pixel3d" ? [
        { id: "fn:symmetry", label: "对称搭", icon: "cube", active: threeSymmetry, run: () => setThreeSymmetry(!threeSymmetry) },
        { id: "fn:copytop", label: "复制层", icon: "cube", run: copyTopLayer },
      ] : []),
    ]),
    ...(mode !== "three" ? [{ id: "fn:layers", label: "图层", icon: "tools", run: () => { setDrawerOpen(false); setSheet("layers"); } }] : []),
    { id: "fn:reset", label: "初始化", icon: "rotate", run: openResetConfirm },
    { id: "fn:save", label: "保存", icon: "tools", run: () => (isEmpty ? setNotice("画板还是空的，先画点什么吧") : save.mutate()) },
    { id: "fn:export", label: "导出", icon: "arrow", run: () => openExport() },
    { id: "fn:video", label: "视频区", icon: "arrow", run: () => { setDrawerOpen(false); openVideo(); } },
    { id: "fn:settings", label: "设置", icon: "tools", run: () => { setDrawerOpen(false); setSheet("settings"); } },
  ];
  const areaTools: { id: string; label: string; icon: string; active: boolean; run: () => void }[] = [
    ...areaToolList.map((t) => ({
      ...t,
      active: activeCommonTool === t.id,
      run: () => {
        if (mode === "sketch") {
          setSketchTool(t.id as SketchTool);
          if (curvePtsRef.current.length) { setCurvePts([]); scheduleAutosave("sketch"); }
        } else if (mode === "pixel") setPixelTool(t.id as PixelTool);
        else setThreeTool(t.id as ThreeTool);
      },
    })),
    ...commonFunctions.map((f) => ({ ...f, active: f.active ?? false })),
  ];
  // The name only: use the tool/function right away, whether or not it is
  // ticked into the upper row, and never change that row. On a phone the
  // drawer then gets out of the way so the tool is in hand on the canvas
  // (初始化 too: its dialog pops up over the canvas, not back inside the
  // 工具 interface) — except the small
  // settings people may tap more than once (线宽/实心/对称搭).
  const useToolboxItem = (t: (typeof areaTools)[number]) => {
    t.run();
    if (!isLarge && !["fn:width", "fn:solid", "fn:symmetry"].includes(t.id)) setDrawerOpen(false);
  };
  const freshSketch = factorySketchSize(availW, availH, typeof window === "undefined" ? 1 : window.devicePixelRatio);
  const freshPixel = factoryPixelSize(availW, availH);
  const freshSpace = factoryThreeSpace(availW, availH);
  const freshPrecision = threePrecisionSteps(freshSpace);
  const factoryReset = async () => {
    if (resetBusy) return;
    const m = mode;
    const empty = modeEmpty(m) && (m !== "sketch" || curvePtsRef.current.length === 0);
    setResetError("");
    setResetBusy(true);
    try {
      if (!empty) {
        // The newest strokes first, then the whole old work into the
        // 临时文件夹 with a preview of exactly what is on screen. Any
        // failure stops here: nothing is cleared until the old work is
        // safely filed where 素材管理 can find it again.
        if (metaRefs.current[m].id == null) scheduleAutosave(m);
        await runAutosave(m);
        const id = metaRefs.current[m].id;
        if (autosaveDirty.current[m] || id == null) {
          setResetError("旧内容还没保存上，先不清空，正在重试。等一下再点「确认清空并恢复默认」。");
          setNotice("旧内容还没保存上，先不清空，正在重试");
          return;
        }
        // The preview must never block keeping the work itself: a huge
        // photo-backed sheet can outgrow the PNG limit (or a canvas can
        // refuse to export), and then the old thumbnail simply stays.
        let preview = "";
        try {
          const png = previewFor(m);
          if (png.length <= 1_500_000) preview = png;
        } catch { preview = ""; }
        await api.keepInTempBeforeReset({ id, mode: m, pngBase64: preview });
        autosaveTokens.current[m] += 1;
        setMeta(m, { id: null, title: "" });
        setSaveStates((st) => ({ ...st, [m]: { state: "idle" as const } }));
        void queryClient.invalidateQueries({ queryKey: ["drawings"] });
        void queryClient.invalidateQueries({ queryKey: ["storage"] });
      }
      setResetConfirming(null);
      setDrawerOpen(false);
      if (m === "sketch") {
        const layer = newSketchLayer("图层 1");
        commitSketch(syncSketch({
          kind: "sketch", width: freshSketch.width, height: freshSketch.height, originX: 0, originY: 0,
          shapes: [], layers: [layer], currentLayer: layer.id, background: null,
        }));
        setCurvePts([]);
        clearSketchSelection();
        setTextAt(null);
        setSketchView({ scale: 1, x: 0, y: 0 });
        setNotice(empty
          ? `涂画初始化好了：新纸 ${freshSketch.width}×${freshSketch.height}`
          : `涂画清好了：${freshSketch.width}×${freshSketch.height}，旧的在临时文件夹`);
        return;
      }
      if (m === "pixel") {
        commitPixel(emptyPixel(freshPixel));
        setView({ scale: 1, x: 0, y: 0 });
        setNotice(empty
          ? `像素2D初始化好了：${freshPixel}×${freshPixel} 格`
          : `像素2D清好了：${freshPixel}×${freshPixel} 格，旧的在临时文件夹`);
        return;
      }
      // 像素3D and 3D are one scene in one room, exactly as 清空 already
      // treats them: blocks, smoothed mesh, original model, objects and
      // lines go together, whichever tab asked. The tab itself stays put.
      commitThree({
        ...emptyThree(),
        space: freshSpace,
        view: threeView === "voxel" ? "voxel" : "smooth",
        syncViews: threeRef.current.syncViews,
      }, { linked: false });
      setSelectedObject(null);
      setThreeSelection(null);
      setSelectionMoving(false);
      setCameraReset(cameraReset + 1);
      setNotice(empty
        ? `${resetArea}初始化好了：${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} 格`
        : `${resetArea}清好了：${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} 格，旧的在临时文件夹`);
    } catch {
      setResetError("旧内容没存进临时文件夹，先不清空，请再试一次。");
      setNotice("旧内容没存进临时文件夹，先不清空，请再试一次");
    } finally {
      setResetBusy(false);
    }
  };
  const saveState = saveStates[mode];
  const saveText =
    saveState.state === "saving"
      ? "正在自动保存…"
      : saveState.state === "error"
        ? "自动保存失败，画还在，正在重试"
        : saveState.at
          ? `已自动保存 ${timeLabel(saveState.at)}`
          : "画一笔就会自动保存";

  // 信息区 lines. Everyday lines take turns; a job in progress goes first and
  // stays. A sync only speaks up when it is slow, so ordinary strokes (saved
  // in well under a second) never interrupt the rotation.
  const syncing = save.isPending
    || Object.values(saveStates).some((s) => s.state === "saving" || s.state === "error");
  useEffect(() => {
    if (!syncing) {
      setShowSyncTask(false);
      return;
    }
    const t = setTimeout(() => setShowSyncTask(true), 900);
    return () => clearTimeout(t);
  }, [syncing]);
  const priorityInfoItems: InfoItem[] = [];
  if (infoFlash) priorityInfoItems.push(infoFlash);
  if (startVideo.isPending || (videoJobId != null && !videos.some((v) => v.id === videoJobId))) {
    priorityInfoItems.push({
      id: "video-new",
      text: infoTaskText(
        startVideo.isPending ? "正在把视频任务发给 Sunny" : "正在生成视频",
        videoTaskPrompt || videoPrompt,
      ),
      tone: "task",
    });
  }
  pendingVideos.forEach((v) => priorityInfoItems.push({
    id: v.id === videoJobId && !startVideo.isPending ? "video-new" : `video-${v.id}`,
    text: infoTaskText("正在生成视频", v.video?.prompt || v.title),
    tone: "task",
  }));
  if (generateAi.isPending) {
    priorityInfoItems.push({
      id: "ai-generating",
      text: infoTaskText("正在生成 AI 图", aiTaskPrompt || aiPrompt),
      tone: "task",
    });
  }
  const photoDocInfo = (() => { try { return photoState.data?.current ? JSON.parse(photoState.data.current.document) as { sunnyStatus?: string; sunnyRequest?: string } : null; } catch { return null; } })();
  const audioDocInfo = (() => { try { return audioState.data?.current ? JSON.parse(audioState.data.current.document) as { sunnyStatus?: string; sunnyRequest?: string } : null; } catch { return null; } })();
  if (liveCapturing) priorityInfoItems.push({ id: "live", text: "正在捕捉实时画面：每 1.5 秒存一帧到临时文件夹，最多最近 100 张…", tone: "task" });
  if (photoDocInfo?.sunnyStatus === "pending") priorityInfoItems.push({ id: "photo-edit", text: infoTaskText("Sunny 正在改照片", photoDocInfo.sunnyRequest ?? ""), tone: "task" });
  if (audioDocInfo?.sunnyStatus === "pending") priorityInfoItems.push({ id: "audio-edit", text: infoTaskText("正在处理音频", audioDocInfo.sunnyRequest ?? ""), tone: "task" });
  if (showSyncTask && syncing) {
    priorityInfoItems.push({
      id: "syncing",
      text: Object.values(saveStates).some((s) => s.state === "error")
        ? "正在同步：自动保存没成功，画还在，正在重试…"
        : "正在同步：把最新画作保存好…",
      tone: "task",
    });
  }
  const retentionText = (storage.data?.retention_days ?? retentionDays)
    ? `临时文件夹 ${storage.data?.retention_days ?? retentionDays} 天`
    : "临时文件夹永久保存";
  // 过期提醒: one unified red line when anything is in its last 24 hours,
  // never one per file, shown once an hour for a few seconds rather than
  // sitting in the rotation. Favourites, permanent folders and protected
  // originals have no expires_at and never count here.
  const expiringSoon = (storage.data?.items ?? []).filter(
    (i) => i.expires_at != null && new Date(i.expires_at).getTime() - Date.now() <= 86_400_000,
  );
  const hasExpiring = expiringSoon.length > 0;
  useEffect(() => {
    if (!hasExpiring) { setShowExpiryReminder(false); return; }
    let hide: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const last = Number(localStorage.getItem("tu-hua-ban-expiry-reminder-at") ?? 0) || 0;
      if (Date.now() - last < 3_600_000) return;
      localStorage.setItem("tu-hua-ban-expiry-reminder-at", String(Date.now()));
      setShowExpiryReminder(true);
      hide = setTimeout(() => setShowExpiryReminder(false), 15_000);
    };
    check();
    const t = setInterval(check, 30_000);
    return () => { clearInterval(t); if (hide) clearTimeout(hide); };
  }, [hasExpiring]);
  if (showExpiryReminder && hasExpiring) {
    priorityInfoItems.unshift({
      id: "expiry", tone: "expiry", urgent: true, dwellMs: 14_000,
      text: `过期提醒：有 ${expiringSoon.length} 个文件 24 小时内将要自动删除，点旁边按钮进临时文件夹处理，红框标出的就是`,
      action: {
        label: "去临时文件夹",
        onClick: () => { setShowExpiryReminder(false); setOpenTempNonce((n) => n + 1); setSheet("gallery"); },
      },
    });
  }
  const normalInfoItems: InfoItem[] = [
    { id: "version", text: APP_VERSION, strong: true, dwellMs: 2400 },
    {
      id: "current",
      text: `${mode === "sketch" ? "涂画" : mode === "pixel" ? "像素2D" : threeView === "voxel" ? "像素3D" : "3D"} · ${meta.title || defaultTitle(mode)}`
        + (mode === "sketch" ? ` · 画布 ${sketch.width}×${sketch.height} · 当前层 ${currentSketchLayer(sketch).name}（共 ${sketch.layers.length} 层） · 涂画联动${photoLink ? "照片" : aiLink ? "AI单向" : "关"}` : "")
        + (mode === "pixel" ? ` · 画布 ${pixel.size}×${pixel.size} 格 · 第 ${pixel.frameIndex + 1} 帧 · 当前层 ${activeLayer(pixel).name}` : "")
        + (mode === "three" ? ` · 空间 ${three.space.width}×${three.space.depth}×${three.space.height} 格（长×宽×高） · ${three.voxels.length} 个方块 · 联动${three.syncViews ? "开" : "关"}` : ""),
    },
    { id: "save", text: saveText, tone: saveState.state === "error" ? "error" : "normal" },
    ...(deviceState?.devices.length
      ? [{
          id: "devices",
          text: `在线设备 ${deviceState.devices.length} 台 · 当前操控 ${deviceState.devices.find((d) => d.id === deviceState.control.device_id)?.name ?? "还没定"}`
            + `${deviceState.control.device_id === thisDeviceId ? "（本机）" : ""} · 内容各台同步，设置里能改选`,
        }]
      : []),
    ...(drawings.data ? [{ id: "count", text: `素材管理 ${drawings.data.drawings.length} 个作品` }] : []),
    { id: "photo", text: photoState.data?.current ? `照片区 · ${photoState.data.current.title}` : "照片区 · 还没有照片，可手机拍照或上传" },
    { id: "audio", text: audioState.data?.current ? `音频区 · ${audioState.data.current.title}` : "音频区 · 还没有音频" },
    {
      id: "storage",
      text: storage.data ? `空间占用 ${formatBytes(storage.data.total_bytes)} · ${retentionText}` : retentionText,
    },
  ];

  const toolBtn = (active: boolean) =>
    `flex ${isLarge ? "h-12 gap-0.5 rounded-xl text-xs" : "h-9 gap-0 rounded-lg text-[10px] leading-tight"} flex-col items-center justify-center font-semibold ${
      active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"
    }`;
  const smallBtn = `rounded-lg bg-[var(--bg)] ${isLarge ? "px-3 py-1.5 text-sm" : "px-2.5 py-1 text-xs"} font-semibold text-[var(--text)] disabled:opacity-35`;
  const ctxBtn = `${isLarge ? "h-9 text-sm" : "h-8 text-xs"} rounded-lg font-bold`;
  const ctxLabel = `${isLarge ? "text-sm" : "text-xs"} font-semibold text-[var(--dim)]`;
  const currentThreeBounds = threeBounds(three.space);
  const chipBtn = (active: boolean) =>
    `rounded-lg px-3 py-2 text-sm font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;
  // AI 风格/尺寸: label and options share one row, so the chips stay slim.
  const optionChip = (active: boolean) =>
    `min-w-0 whitespace-nowrap rounded-lg px-1 py-2 text-[13px] font-bold ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`;

  // 清空并恢复默认 sits with each area's size row (the one 工具 drawer on a phone, the
  // side panel on a large screen). One tap only pops the dialog up,
  // which names where the old work is kept, for how long, and the exact
  // size this screen's board area gives; nothing is cleared until 确认,
  // and nothing at all if keeping the old work fails.
  const freshSizeText = mode === "sketch"
    ? `新纸 ${freshSketch.width}×${freshSketch.height}`
    : mode === "pixel"
      ? `${freshPixel}×${freshPixel} 格`
      : `新空间 ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} 格${threeView === "voxel" ? "" : `，左下角精度 ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}`}`;
  // An empty area is the first-use case: nothing to lose, the same tap
  // simply sizes the blank board to this device before work starts.
  const resetEmpty = isEmpty && (mode !== "sketch" || curvePts.length === 0);
  // Retention is the 临时文件夹's own rule (seven days unless the user
  // changed it), and a favourite is always exempt — say whichever is true.
  const resetFavorite = drawings.data?.drawings.find((d) => d.id === meta.id)?.favorite === true;
  const resetKeepText = resetFavorite
    ? "旧内容不会马上删：先把现在这一份完整放进素材管理的临时文件夹，它收藏过，所以不会自动删除，随时能找回来"
    : retentionDays > 0
      ? `旧内容不会马上删：先把现在这一份完整放进素材管理的临时文件夹，${retentionDays} 天后没移走才自动删除；移进其他文件夹（自建的默认永久）或收藏就长久保留`
      : "旧内容不会马上删：先把现在这一份完整放进素材管理的临时文件夹，临时文件夹现在不自动删除，随时能找回来";
  const resetConfirmText = mode === "sketch"
    ? resetEmpty
      ? `涂画现在是空的（${sketch.width}×${sketch.height}），正好初始化：换成按本机现在这块画布区算的新纸 ${freshSketch.width}×${freshSketch.height}，只有一个「图层 1」，本机视角回到看整张。以后有内容时再点它，旧的会先完整放进素材管理的临时文件夹，再一键清掉全部图层，不用逐层清。`
      : `现在打开的这一幅涂画（${sketch.width}×${sketch.height}，共 ${sketch.layers.length} 层）一键清掉全部图层、底图和笔迹，不用逐个图层清。${resetKeepText}，继续画新的也不会盖掉它。存好以后才另开按本机现在这块画布区算的新纸 ${freshSketch.width}×${freshSketch.height}，只有一个「图层 1」，本机视角回到看整张；点撤销也能退回清空前。别的作品不动。`
    : mode === "pixel"
      ? resetEmpty
        ? `像素2D现在是空的（${pixel.size}×${pixel.size} 格），正好初始化：换成按本机现在这块画布区算的 ${freshPixel}×${freshPixel} 格，一帧一层，本机视角回到看整张。以后有内容时再点它，旧的会先完整放进素材管理的临时文件夹，再一键清掉全部帧和图层。`
        : `现在打开的这一幅像素2D（${pixel.size}×${pixel.size} 格，共 ${pixel.frames.length} 帧）一键清掉全部帧和图层。${resetKeepText}，继续画新的也不会盖掉它。存好以后才另开按本机现在这块画布区算的 ${freshPixel}×${freshPixel} 格，一帧一层，本机视角回到看整张；点撤销也能退回清空前。别的作品不动。`
      : resetEmpty
        ? `像素3D和3D是同一个场景、同一空间，现在是空的（${three.space.width}×${three.space.depth}×${three.space.height} 格），正好初始化：空间换成按本机现在这块画布区算的 ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} 格（3D 左下角精度 ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}），本机相机复位，联动开关不动。以后有内容时再点它，旧场景会先完整放进素材管理的临时文件夹，再一键清掉。`
        : `像素3D和3D是同一个场景、同一空间：现在打开的这一场景（${three.space.width}×${three.space.depth}×${three.space.height} 格）一键清掉方块、平滑版、原模型、物体和线条。${resetKeepText}，继续搭新的也不会盖掉它。存好以后才另开按本机现在这块画布区算的 ${freshSpace.width}×${freshSpace.depth}×${freshSpace.height} 格（3D 左下角精度 ${freshPrecision.width}×${freshPrecision.depth}×${freshPrecision.height}），本机相机复位，联动开关不动；点撤销也能退回清空前。别的作品不动。`;
  const factoryResetRow = (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-label={`${resetArea}清空并恢复默认`}
        aria-haspopup="dialog"
        className={`${ctxBtn} border border-[#c62f2f] bg-[var(--surface)] px-3 text-[#c62f2f] dark:border-[#ff8a8a] dark:text-[#ff8a8a]`}
        onClick={openResetConfirm}
      >
        清空并恢复默认
      </button>
      <span className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
        {resetEmpty ? "这里是空的，先按本机画布区初始化" : `旧的先放临时文件夹，再清空${mode === "three" ? "这一场景（像素3D和3D一起）" : "现在这一幅"}并按本机定尺寸`}：{freshSizeText}
      </span>
    </div>
  );
  // The confirmation itself: a dialog in the middle of the screen, the
  // same in 涂画 / 像素2D / 像素3D / 3D, with what will happen written out
  // and the two choices under it. Nothing behind it can be tapped, the
  // backdrop does not dismiss it (a stray tap should not decide either
  // way), and while the old work is being filed both choices wait.
  const resetDialog = resetConfirming === resetKey ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4 py-6">
      <section
        role="alertdialog"
        aria-modal="true"
        aria-label={`${resetArea}清空并恢复默认确认`}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-2xl bg-[var(--surface)] p-4 text-[var(--text)] shadow-[0_16px_50px_rgba(0,0,0,0.35)]"
        onKeyDown={(e) => {
          // Tab stays between the two choices while the dialog is up.
          if (e.key !== "Tab") return;
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (!first || !last) return;
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }}
      >
        <h2 className="text-lg font-bold">{resetArea}初始化</h2>
        <p className="mt-2 text-sm font-semibold leading-6">{resetConfirmText}</p>
        {resetError && (
          <p role="alert" className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm font-bold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{resetError}</p>
        )}
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            autoFocus
            aria-label={`取消${resetArea}清空并恢复默认`}
            disabled={resetBusy}
            className="h-12 min-w-0 flex-1 rounded-xl bg-[var(--bg)] text-base font-bold text-[var(--text)] disabled:opacity-40"
            onClick={closeResetConfirm}
          >
            取消
          </button>
          <button
            type="button"
            aria-label={`确认${resetArea}清空并恢复默认`}
            disabled={resetBusy}
            className="h-12 min-w-0 flex-[1.7] rounded-xl bg-[#c62f2f] px-2 text-base font-bold text-white disabled:opacity-50"
            onClick={() => void factoryReset()}
          >
            {resetBusy ? (resetEmpty ? "正在初始化…" : "正在存旧内容…") : "确认清空并恢复默认"}
          </button>
        </div>
      </section>
    </div>
  ) : null;

  const selectionControls = mode === "three" && threeTool === "select" ? (
    <section aria-label="选取和选中操作" className={isLarge ? "space-y-2 rounded-xl bg-[var(--bg)] p-2.5" : "space-y-1.5 bg-[var(--surface)] px-1.5 pt-1.5"}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>选取</span>
        <button type="button" aria-label="选取单选" aria-pressed={!selectionMultiple} className={`${ctxBtn} px-3 ${!selectionMultiple ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`} onClick={() => chooseSelectionMultiple(false)}>单选</button>
        <button type="button" aria-label="选取多选" aria-pressed={selectionMultiple} className={`${ctxBtn} px-3 ${selectionMultiple ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--surface)]"}`} onClick={() => chooseSelectionMultiple(true)}>多选</button>
        <span role="status" className="text-xs font-bold text-[var(--dim)]">
          已选 {selectionCount} {threeView === "voxel" ? "块" : "个物体"}
        </span>
        <span className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
          {selectionMoving ? "按住一个已选中的拖动，橙色是落点，红色放不下" : selectionMultiple ? "点选可增减，拖框可圈一堆" : "点一个就换选它，点空地取消"}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>选好后</span>
        <button type="button" aria-label="给选中换颜色" disabled={!selectionCount} className={`${ctxBtn} inline-flex items-center gap-1.5 bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={recolourSelection}>
          <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-black/20" style={{ background: color }} />
          换颜色
        </button>
        <button type="button" aria-label="删除选中" disabled={!selectionCount} className={`${ctxBtn} bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={deleteSelection}>删除</button>
        <button
          type="button"
          aria-label={selectionMoving ? "取消移动选中" : "移动选中"}
          aria-pressed={selectionMoving}
          disabled={!selectionCount}
          className={`${ctxBtn} px-3 disabled:opacity-35 ${selectionMoving ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)]"}`}
          onClick={() => setSelectionMoving(!selectionMoving)}
        >
          {selectionMoving ? "取消移动" : "移动"}
        </button>
        <button type="button" aria-label="清除选取" disabled={!selectionCount} className={`${ctxBtn} bg-[var(--surface)] px-3 disabled:opacity-35`} onClick={() => { setThreeSelection(null); setSelectionMoving(false); }}>清除</button>
      </div>
    </section>
  ) : null;

  const sketchSelectionControls = mode === "sketch" && sketchTool === "select" ? (
    <section aria-label="涂画抓取和选区操作" className={isLarge ? "space-y-2 rounded-xl bg-[var(--bg)] p-2.5" : "space-y-1.5 bg-[var(--surface)] px-2 pt-1.5"}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>抓取</span>
        <button type="button" aria-label="抓取框选" aria-pressed={sketchSelectKind === "rect"} className={`${ctxBtn} px-3 ${sketchSelectKind === "rect" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setSketchSelectKind("rect"); setSketchSelectionMoving(false); }}>框选</button>
        <button type="button" aria-label="抓取套索" aria-pressed={sketchSelectKind === "lasso"} className={`${ctxBtn} px-3 ${sketchSelectKind === "lasso" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setSketchSelectKind("lasso"); setSketchSelectionMoving(false); }}>套索</button>
        <span role="status" className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
          {sketchSelectionBusy || (sketchSelection
            ? `已选「${currentSketchLayer(sketch).name}」一块，橙色虚线里面`
            : `只抓当前层「${currentSketchLayer(sketch).name}」；复杂的可口述让 Sunny 抓`)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={ctxLabel}>选好后</span>
        <button type="button" aria-label="抓成新图层" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={() => void grabSketchToLayer()}>抓成图层</button>
        <button
          type="button"
          aria-label={sketchSelectionMoving ? "取消移动选区" : "移动选区"}
          aria-pressed={sketchSelectionMoving}
          disabled={!sketchSelection || Boolean(sketchSelectionBusy)}
          className={`${ctxBtn} px-2.5 disabled:opacity-35 ${sketchSelectionMoving ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--bg)]"}`}
          onClick={() => setSketchSelectionMoving(!sketchSelectionMoving)}
        >
          {sketchSelectionMoving ? "取消移动" : "移动"}
        </button>
        <button type="button" aria-label="删除选区" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={deleteSketchSelection}>删除</button>
        <button type="button" aria-label="给选区换颜色" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} inline-flex items-center gap-1.5 bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={() => void recolourSketchSelection()}>
          <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-black/20" style={{ background: color }} />
          换颜色
        </button>
        <button type="button" aria-label="清除选区" disabled={!sketchSelection || Boolean(sketchSelectionBusy)} className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} onClick={clearSketchSelection}>清除</button>
      </div>
    </section>
  ) : null;

  // 涂画 with no stack still undoes its own visible strokes (peelSketch).
  const canUndo = mode === "sketch"
    ? sketchPast.length > 0 || sketch.layers.some((l) => l.visible && l.shapes.length > 0)
    : mode === "pixel" ? pixelPast.length > 0 : threePast.length > 0;
  const canRedo = mode === "sketch" ? sketchFuture.length > 0 : mode === "pixel" ? pixelFuture.length > 0 : threeFuture.length > 0;
  const sketchCurrent = currentSketchLayer(sketch);
  const pixelCurrent = activeLayer(pixel);
  const clearLabel = mode === "three" ? "清空" : "清空当前层";
  const clearDisabled = mode === "sketch"
    ? sketchLayerEmpty(sketchCurrent) && curvePts.length === 0
    : mode === "pixel"
      ? pixelCurrent.cells.every((c) => !c)
      : isEmpty;
  const clearBoard = () => {
    if (mode === "sketch") {
      const doc = sketchRef.current;
      const name = currentSketchLayer(doc).name;
      commitSketch(mapSketchLayer(doc, doc.currentLayer, (l) => ({ ...l, shapes: [], image: null, photoLink: undefined })));
      setCurvePts([]);
      setNotice(`「${name}」这一层清空了，其他层没动。点撤销能找回来`);
      return;
    }
    if (mode === "pixel") {
      const name = activeLayer(pixelRef.current).name;
      commitPixel(withActiveCells(pixelRef.current, blankCells(pixelRef.current.size)));
      setNotice(`「${name}」这一层清空了，其他层和帧没动。点撤销能找回来`);
      return;
    }
    commitThree({ ...emptyThree(), space: threeRef.current.space, syncViews: threeRef.current.syncViews }, { linked: false });
    setSelectedObject(null);
    setNotice("清空了。点撤销能找回来");
  };

  // ---- 图层: the same operations in 涂画 and 像素2D ----
  const selectSketchLayer = (id: string) => {
    const doc = sketchRef.current;
    const layer = doc.layers.find((l) => l.id === id);
    if (!layer) return;
    setCurvePts([]);
    changeSketch({ ...doc, currentLayer: id });
    setNotice(`现在画的是「${layer.name}」这一层`);
  };
  const addSketchLayer = () => {
    const doc = sketchRef.current;
    if (doc.layers.length >= MAX_SKETCH_LAYERS) return;
    const layer = newSketchLayer(uniqueLayerName(doc.layers.map((l) => l.name)));
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const layers = [...doc.layers];
    layers.splice(at + 1, 0, layer);
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: layer.id });
    setNotice(`加了「${layer.name}」，就在刚才那层上面，现在画的是它`);
  };
  const deleteSketchLayer = () => {
    const doc = sketchRef.current;
    if (doc.layers.length <= 1) return;
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const name = currentSketchLayer(doc).name;
    const layers = doc.layers.filter((l) => l.id !== doc.currentLayer);
    const current = layers[Math.min(at, layers.length - 1)] ?? layers[0];
    setCurvePts([]);
    commitSketch({ ...doc, layers, currentLayer: current?.id ?? "" });
    setNotice(`「${name}」这一层删掉了。点撤销能找回来`);
  };
  const moveSketchLayer = (dir: 1 | -1) => {
    const doc = sketchRef.current;
    const at = doc.layers.findIndex((l) => l.id === doc.currentLayer);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= doc.layers.length) return;
    const layers = [...doc.layers];
    const [layer] = layers.splice(at, 1);
    if (!layer) return;
    layers.splice(to, 0, layer);
    commitSketch({ ...doc, layers });
  };
  const editPixelLayers = (fn: (doc: PixelDoc) => void, history = true) => {
    const next = clonePixel(pixelRef.current);
    fn(next);
    const synced = syncPixel(next);
    if (history) commitPixel(synced);
    else { setPixel(synced); scheduleAutosave("pixel"); }
  };
  const sketchLayerRows = useMemo(
    () => (sheet === "layers" && mode === "sketch"
      ? sketch.layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          thumb: sketchLayerCanvas(l, sketch, sketchImages, 0.12).toDataURL("image/png"),
          badge: l.image ? "有原图" : sketchLayerEmpty(l) ? "空" : "",
        }))
      : []),
    [sheet, mode, sketch, sketchImages],
  );
  const pixelLayerRows = useMemo(
    () => (sheet === "layers" && mode === "pixel"
      ? activeFrame(pixel).layers.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          thumb: pixelCellsCanvas(l.cells, pixel.size, Math.max(1, Math.round(128 / pixel.size)), true).toDataURL("image/png"),
          badge: l.cells.every((c) => !c) ? "空" : "",
        }))
      : []),
    [sheet, mode, pixel],
  );
  const layerPanel = mode === "pixel" ? (
    <LayerPanel
      layers={pixelLayerRows}
      currentId={pixelCurrent.id}
      maxLayers={8}
      thumbClass="h-11 w-11 [image-rendering:pixelated]"
      note={`第 ${pixel.frameIndex + 1} 帧的图层，最上面一层排在最前面，上面会挡住下面。点一层选中它，画笔、填充、橡皮和清空都只改选中的这一层；换帧和帧动画在工具箱里。`}
      currentNote="清空只清当前层，其他层和别的帧都不动。"
      onSelect={(id) => {
        const at = activeFrame(pixelRef.current).layers.findIndex((l) => l.id === id);
        if (at < 0) return;
        editPixelLayers((d) => { d.layerIndex = at; }, false);
        setNotice(`现在画的是「${activeFrame(pixelRef.current).layers[at]?.name ?? ""}」这一层`);
      }}
      onToggleVisible={(id) => editPixelLayers((d) => {
        const l = activeFrame(d).layers.find((x) => x.id === id);
        if (l) l.visible = !l.visible;
      })}
      onAdd={() => editPixelLayers((d) => {
        const f = activeFrame(d);
        if (f.layers.length >= 8) return;
        f.layers.splice(d.layerIndex + 1, 0, {
          id: uid(), name: uniqueLayerName(f.layers.map((l) => l.name)), visible: true, cells: blankCells(d.size),
        });
        d.layerIndex += 1;
      })}
      onDelete={() => editPixelLayers((d) => {
        const f = activeFrame(d);
        if (f.layers.length <= 1) return;
        f.layers.splice(d.layerIndex, 1);
        d.layerIndex = Math.min(d.layerIndex, f.layers.length - 1);
      })}
      onMove={(dir) => editPixelLayers((d) => {
        const f = activeFrame(d);
        const to = d.layerIndex + dir;
        if (to < 0 || to >= f.layers.length) return;
        const [layer] = f.layers.splice(d.layerIndex, 1);
        if (!layer) return;
        f.layers.splice(to, 0, layer);
        d.layerIndex = to;
      })}
      onRename={(name) => editPixelLayers((d) => { activeLayer(d).name = name; })}
    />
  ) : (
    <LayerPanel
      layers={sketchLayerRows}
      currentId={sketch.currentLayer}
      maxLayers={MAX_SKETCH_LAYERS}
      note="最上面一层排在最前面，上面会挡住下面。点一层选中它，画笔、形状、文字、橡皮和清空都只改选中的这一层。"
      currentNote={sketchCurrent.image
        ? "当前层有原图：画笔是在这层上盖笔迹，橡皮能擦掉这层看到的内容；原图文件本身没改，点撤销能回来。清空当前层会把这层的图和笔迹都清掉，其他层不动。"
        : "清空只清当前层，其他层不动。"}
      opacity={sketchCurrent.opacity}
      onSelect={selectSketchLayer}
      onToggleVisible={(id) => commitSketch(mapSketchLayer(sketchRef.current, id, (l) => ({ ...l, visible: !l.visible })))}
      onAdd={addSketchLayer}
      onDelete={deleteSketchLayer}
      onMove={moveSketchLayer}
      onRename={(name) => commitSketch(mapSketchLayer(sketchRef.current, sketchRef.current.currentLayer, (l) => ({ ...l, name })))}
      onOpacity={(opacity) => changeSketch(mapSketchLayer(sketchRef.current, sketchRef.current.currentLayer, (l) => ({ ...l, opacity, visible: true })))}
    />
  );
  const compactColors = <ColorButton compact color={color} onColor={(c) => { setColor(c); if (threeView === "voxel") setBlockChoice("color"); }} />;
  // 联动开关: small, in the bottom toolbar on a phone (both 像素3D and 3D),
  // at the top of the 3D panel on a large screen. Default on.
  const syncSwitch = (
    <button
      type="button"
      role="switch"
      aria-checked={three.syncViews}
      aria-label="联动"
      title={three.syncViews ? "联动开着：改哪边，另一边跟着变" : "联动关着：两边各改各的"}
      onClick={toggleSyncViews}
      className="flex h-9 w-[46px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl bg-[var(--bg)] font-bold text-[var(--text)]"
    >
      <span className="text-[10px] leading-none">联动</span>
      <span aria-hidden="true" className={`relative h-4 w-7 rounded-full transition-colors ${three.syncViews ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${three.syncViews ? "left-[14px]" : "left-0.5"}`} />
      </span>
    </button>
  );

  const boardArea = (
    <div className="relative h-full min-h-0 min-w-0">
        <div ref={wrapRef} className={`flex h-full w-full items-center justify-center ${isLarge ? "p-2" : "p-0.5"}`}>
          {!boardLoaded ? (
            <p className="text-sm font-semibold text-[var(--dim)]">正在拿回你的草稿…</p>
          ) : mode === "three" ? (
            <Suspense fallback={zoneLoading}>
            <ThreeBoard
              doc={three}
              tool={threeTool}
              color={color}
              block={blockChoice}
              symmetry={threeSymmetry}
              lineHeight={lineHeight}
              selectedId={selectedObject}
              selection={threeSelection}
              selectionMultiple={selectionMultiple}
              selectionMoving={selectionMoving}
              resetSignal={cameraReset}
              viewSignal={cameraVersion}
              screenshotRef={screenshotRef}
              cameraRef={cameraRef}
              onCameraChange={() => setCameraVersion((v) => v + 1)}
              onSelect={setSelectedObject}
              onSelectionChange={setThreeSelection}
              onSelectionMovingChange={setSelectionMoving}
              onCommit={commitThree}
              onNotice={setNotice}
              onCoordinate={(at) => setCoordinate({ mode: "three", ...at })}
            />
            </Suspense>
          ) : (
            <canvas
              key={mode}
              ref={canvasRef}
              width={mode === "sketch" ? sketch.width : BOARD}
              height={mode === "sketch" ? sketch.height : BOARD}
              style={{ width: canvasW, height: canvasH }}
              className="touch-none rounded-md bg-white shadow-[0_2px_14px_rgba(27,37,55,0.22)]"
              role="application"
              aria-label={mode === "sketch" ? "画布，用手指在上面涂画，移动工具拖动画纸，双指缩放平移" : "像素2D画布，点格子上色，移动工具拖动画面，双指缩放平移"}
              onWheel={onCanvasWheel}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            />
          )}
        </div>
        <p
          role="status"
          className={`pointer-events-none absolute left-1/2 top-3 max-w-[92%] -translate-x-1/2 truncate rounded-full px-3 py-1 text-xs font-semibold ${
            notice ? "bg-[#1b2537] text-white" : "bg-white/85 text-[#5b6b80]"
          }`}
        >
          {notice || hint}
        </p>
        <p
          aria-label="操作坐标和当前尺寸"
          style={{ fontSize: coordinateFontSize, lineHeight: 1.25 }}
          className="pointer-events-none absolute bottom-1.5 left-1.5 max-w-[96%] bg-transparent px-1.5 py-0.5 font-mono font-semibold text-[#2b3a4f]"
        >
          {mode === "sketch"
            ? `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"}/${sketch.width}×${sketch.height}`
            : mode === "pixel"
              ? `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"}/${pixel.size}×${pixel.size}`
              : `x:${coordinate?.mode === mode ? coordinate.x : "—"},y:${coordinate?.mode === mode ? coordinate.y : "—"},z:${coordinate?.mode === mode ? coordinate.z ?? "—" : "—"}/${threeView === "voxel" ? `${three.space.width}×${three.space.depth}×${three.space.height}` : `${threePrecision.width}×${threePrecision.depth}×${threePrecision.height}`}`}
        </p>
    </div>
  );
  const toolControls = (
    <>
        {mode === "sketch" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-5 gap-1"}>
            {SKETCH_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={t.label}
                aria-pressed={sketchTool === t.id}
                className={toolBtn(sketchTool === t.id)}
                onClick={() => { setSketchTool(t.id); if (curvePtsRef.current.length) { setCurvePts([]); scheduleAutosave("sketch"); } if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </div>
        )}
        {mode === "pixel" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : "grid grid-cols-8 gap-1"}>
            {PIXEL_TOOLS.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={t.label}
                aria-pressed={pixelTool === t.id}
                className={toolBtn(pixelTool === t.id)}
                onClick={() => { setPixelTool(t.id); if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
            <button type="button" aria-label="像素工具箱" className={toolBtn(pixelTool === "dither" || pixelTool === "replace")} onClick={() => { setDrawerOpen(false); setSheet("pixelTools"); }}>
              <Icon name="tools" />
              工具箱
            </button>
          </div>
        )}
        {mode === "three" && (
          <div className={isLarge ? "grid grid-cols-2 gap-1.5" : threeView === "voxel" ? "grid grid-cols-6 gap-1" : "grid grid-cols-5 gap-1"}>
            {(threeView === "voxel" ? PIXEL3D_TOOLS : SMOOTH3D_TOOLS).map((t) => (
              <button
                key={t.id}
                type="button"
                aria-label={`3D ${t.label}`}
                aria-pressed={threeTool === t.id}
                className={toolBtn(threeTool === t.id)}
                onClick={() => { setThreeTool(t.id); if (!isLarge) setDrawerOpen(false); }}
              >
                <Icon name={t.icon} />
                {t.label}
              </button>
            ))}
          </div>
        )}
        <section aria-label="工具箱：点名字直接用，打勾放进上面那条「用户自选工具栏」" className="mt-2 space-y-1.5">
          <p className="text-xs font-bold text-[var(--dim)]">工具箱 <span className="font-semibold">· 点名字直接用，不用先选进工具栏；点右边小框打勾，才把它放进上面那条「用户自选工具栏」，再点小框拿掉；可以多选，不限个数，那一行默认显示最左边 {COMMON_TOOL_VISIBLE} 个，更多左右滑动看</span></p>
          <div className="flex flex-wrap gap-1">
            {areaTools.map((t) => {
              const picked = commonTools[commonArea].includes(t.id);
              return (
                <div key={t.id} className="flex h-9 max-w-full overflow-hidden rounded-lg border border-[var(--border)]">
                  <button
                    type="button"
                    aria-label={`直接使用${t.label}`}
                    aria-pressed={t.active}
                    onClick={() => useToolboxItem(t)}
                    className={`flex min-w-0 items-center gap-0.5 whitespace-nowrap px-1.5 text-xs font-bold ${t.active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`}
                  >
                    <Icon name={t.icon} />{t.label}
                  </button>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={picked}
                    aria-label={picked ? `把${t.label}从上面那条「用户自选工具栏」拿掉` : `把${t.label}放进上面那条「用户自选工具栏」`}
                    onClick={() => toggleCommonTool(t.id, t.label)}
                    className="flex w-8 shrink-0 items-center justify-center border-l border-[var(--border)] bg-[var(--surface)]"
                  >
                    <span aria-hidden="true" className={`flex h-4 w-4 items-center justify-center rounded-[4px] border text-[11px] font-black leading-none ${picked ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--dim)] text-transparent"}`}>✓</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
    </>
  );
  const colorControls = (
    <div className="flex items-center gap-2">
      <ColorButton color={color} onColor={setColor} />
      <span className="text-xs font-semibold text-[var(--dim)]">{color.toUpperCase()} · 点开圆圈，滑到想要的颜色松手</span>
    </div>
  );
  const blockHotbar = (
    <div className="flex gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="方块栏，左右滑动选方块">
      {BLOCKS.map((b) => (
        <button
          key={b.id}
          type="button"
          aria-label={`方块 ${b.label}`}
          aria-pressed={blockChoice === b.id}
          onClick={() => { setBlockChoice(b.id); if (threeTool === "rotate") setThreeTool("voxel"); }}
          className={`flex shrink-0 items-center rounded-lg border-2 text-[10px] font-bold h-9 gap-1 px-1.5 ${blockChoice === b.id ? "border-[var(--accent)] bg-[var(--surface)]" : "border-transparent bg-black/15 text-white dark:bg-white/10"}`}
        >
          <img src={blockThumb(b.id)} alt="" className={`h-6 w-6 [image-rendering:pixelated]`} />
          {b.label}
        </button>
      ))}
      <button
        type="button"
        aria-label="方块 纯色"
        aria-pressed={blockChoice === "color"}
        onClick={() => { setBlockChoice("color"); if (threeTool === "rotate") setThreeTool("voxel"); }}
        className={`flex shrink-0 items-center rounded-lg border-2 text-[10px] font-bold h-9 gap-1 px-1.5 ${blockChoice === "color" ? "border-[var(--accent)] bg-[var(--surface)]" : "border-transparent bg-black/15 text-white dark:bg-white/10"}`}
      >
        <span className={"h-6 w-6 border border-black/25"} style={{ background: color }} />
        纯色
      </button>
    </div>
  );
  const contextControls = (
    <div className="space-y-2">
        {mode === "sketch" && (
          <>
            {isLarge && sketchSelectionControls}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>线宽</span>
              {WIDTHS.map((w) => (
                <button
                  key={w.v}
                  type="button"
                  aria-label={`线宽${w.label}`}
                  aria-pressed={width === w.v}
                  onClick={() => setWidth(w.v)}
                  className={`flex ${isLarge ? "h-9 flex-1" : "h-8 w-11"} items-center justify-center rounded-lg ${width === w.v ? "bg-[#1b2537] dark:bg-[#eef2f8]" : "bg-[var(--bg)]"}`}
                >
                  <span className={`rounded-full ${width === w.v ? "bg-white dark:bg-[#1b2537]" : "bg-[var(--text)]"}`} style={{ width: 26, height: Math.max(2, w.v / 2) }} />
                </button>
              ))}
              <button type="button" aria-pressed={filled} onClick={() => setFilled(!filled)} className={`${ctxBtn} ${isLarge ? "flex-1" : "px-3"} ${filled ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}>
                实心
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>本机视角 {Math.round(sketchView.scale * 100)}%</span>
              <button type="button" aria-label="缩小画纸" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoomSketch(1 / 1.6)}>−</button>
              <button type="button" aria-label="放大画纸" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoomSketch(1.6)}>＋</button>
              <button type="button" aria-label="复位画纸视角" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setSketchView({ scale: 1, x: 0, y: 0 })}>看整张</button>
              <span className="min-w-0 flex-1 text-[11px] font-semibold text-[var(--dim)]">放大后用「移动」拖，或双指拖，把屏幕外的拖回来</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>画布 {sketch.width}×{sketch.height}</span>
              <button
                type="button"
                aria-label="涂画四周扩充"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={sketch.width >= MAX_SKETCH_W || sketch.height >= MAX_SKETCH_H}
                onClick={expandSketchNow}
              >
                四周扩充
              </button>
              <span className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
                每边 +{SKETCH_EXPAND}，原画坐标和底图位置不动 · 最大 {MAX_SKETCH_W}×{MAX_SKETCH_H}
              </span>
            </div>
            {factoryResetRow}
            {!isLarge && <LayerButton name={sketchCurrent.name} onClick={() => setSheet("layers")} className="h-9 w-full" />}
          </>
        )}

        {mode === "pixel" && (
          <>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>画布 {pixel.size}×{pixel.size} 格</span>
            <button
              type="button"
              aria-label="像素2D四周扩充"
              className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
              disabled={pixel.size >= MAX_PIXEL_SIZE}
              onClick={expandPixelNow}
            >
              四周扩充
            </button>
            <span className="min-w-0 flex-1 text-[11px] font-semibold leading-4 text-[var(--dim)]">
              每边 +{PIXEL_EXPAND} 格，所有帧和图层原画留在中间 · 最大 {MAX_PIXEL_SIZE}×{MAX_PIXEL_SIZE} 格
            </span>
          </div>
          {factoryResetRow}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>网格预设</span>
            {[16, 32, 64].map((s) => (
              <button
                key={s}
                type="button"
                aria-label={`${s}乘${s}网格`}
                aria-pressed={pixel.size === s}
                onClick={() => {
                  if (s !== pixelRef.current.size) {
                    commitPixel(resizePixel(pixelRef.current, s));
                    setView({ scale: 1, x: 0, y: 0 });
                    setNotice(`换成 ${s}×${s} 了，点撤销能换回来`);
                  }
                }}
                className={`${ctxBtn} ${isLarge ? "flex-1" : "px-2.5"} ${pixel.size === s ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
              >
                {s}×{s}
              </button>
            ))}
            <button type="button" aria-label="缩小" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoom(1 / 1.6)}>−</button>
            <button type="button" aria-label="放大" className={`${isLarge ? "h-9 w-10 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => zoom(1.6)}>＋</button>
            <button type="button" aria-label="复位像素视角" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setView({ scale: 1, x: 0, y: 0 })}>看整张</button>
            <span className="text-[11px] font-semibold leading-4 text-[var(--dim)]">本机视角 {Math.round(view.scale * 100)}% · 「移动」或双指拖 · 预设换小会裁边，撤销能找回</span>
          </div>
          {!isLarge && <LayerButton name={pixelCurrent.name} onClick={() => setSheet("layers")} className="h-9 w-full" />}
          </>
        )}

        {mode === "three" && threeTool === "line" && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={ctxLabel}>线条高度 {lineHeight}</span>
            <button type="button" aria-label="线条高度降低" className={`${isLarge ? "h-9 w-11 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => setLineHeight(Math.max(0, lineHeight - 1))}>−</button>
            <button type="button" aria-label="线条高度升高" className={`${isLarge ? "h-9 w-11 text-lg" : "h-8 w-9 text-base"} rounded-lg bg-[var(--bg)] font-bold`} onClick={() => setLineHeight(Math.min(three.space.height, lineHeight + 1))}>＋</button>
            <button
              type="button"
              className={`${ctxBtn} bg-[var(--bg)] ${isLarge ? "flex-1" : "px-2.5"} disabled:opacity-35`}
              disabled={!three.lines.length}
              onClick={() => commitThree({
                ...threeRef.current,
                lines: threeRef.current.lines.map((l, i) => i === threeRef.current.lines.length - 1 ? { ...l, height: Math.min(threeRef.current.space.height, l.height + 1) } : l),
              })}
            >
              拉高上一条
            </button>
            <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setCameraReset(cameraReset + 1)}>复位视角</button>
          </div>
        )}
        {mode === "three" && threeTool === "object" && (
          <>
            <div className={isLarge ? "grid grid-cols-3 gap-1.5" : "flex flex-wrap gap-1.5"}>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("box")}>加方块</button>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("sphere")}>加球</button>
              <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-3`} onClick={() => addObject("cylinder")}>加圆柱</button>
            </div>
            {currentObject && (
              <div className="grid grid-cols-5 gap-1">
                {([
                  ["左移", () => patchObject({ x: Math.max(currentThreeBounds.minX, currentObject.x - 0.5) })],
                  ["右移", () => patchObject({ x: Math.min(currentThreeBounds.maxX, currentObject.x + 0.5) })],
                  ["前移", () => patchObject({ z: Math.min(currentThreeBounds.maxZ, currentObject.z + 0.5) })],
                  ["后移", () => patchObject({ z: Math.max(currentThreeBounds.minZ, currentObject.z - 0.5) })],
                  ["升高", () => patchObject({ y: Math.min(three.space.height, currentObject.y + 0.5) })],
                  ["降低", () => patchObject({ y: Math.max(0.3, currentObject.y - 0.5) })],
                  ["缩小", () => patchObject({ scale: Math.max(0.4, currentObject.scale - 0.2) })],
                  ["放大", () => patchObject({ scale: Math.min(3, currentObject.scale + 0.2) })],
                  ["换色", () => patchObject({ color })],
                  ["删物体", () => {
                    commitThree({ ...threeRef.current, objects: threeRef.current.objects.filter((o) => o.id !== currentObject.id) });
                    setSelectedObject(null);
                  }],
                ] as [string, () => void][]).map(([label, fn]) => (
                  <button key={label} type="button" aria-label={`物体${label}`} className={`${isLarge ? "h-9 text-xs" : "h-8 text-[11px]"} rounded-lg bg-[var(--bg)] font-bold`} onClick={fn}>{label}</button>
                ))}
              </div>
            )}
          </>
        )}
        {mode === "three" && (
          <div className="space-y-2.5">
            {isLarge && selectionControls}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={ctxLabel}>空间 {three.space.width}×{three.space.depth}×{three.space.height} 格（长×宽×高）</span>
              <button
                type="button"
                aria-label="扩地板"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={three.space.width >= MAX_SPACE || three.space.depth >= MAX_SPACE}
                onClick={expandThreeFloor}
              >
                扩地板
              </button>
              <button
                type="button"
                aria-label="加高度"
                className={`${ctxBtn} bg-[var(--accent)] px-3 text-[var(--on-accent)] disabled:opacity-35`}
                disabled={three.space.height >= MAX_SPACE}
                onClick={expandThreeHeight}
              >
                加高度
              </button>
              <span className="w-full text-[11px] font-semibold leading-4 text-[var(--dim)]">
                像素3D和3D是同一空间；扩地板四周各 +{FLOOR_EXPAND} 格，加高度 +{HEIGHT_EXPAND} 格，方块和模型不动 · 最大 {MAX_SPACE}×{MAX_SPACE}×{MAX_SPACE} 格
              </span>
              {threeView !== "voxel" && (
                <span className="w-full text-[11px] font-semibold leading-4 text-[var(--dim)]">
                  3D不是方块堆的：模型顶点坐标存到 0.001 格，所以左下角按实际精度显示（格数×1000，只留左下角那一份，底栏不再重复）。这是坐标能分多细，不是能堆那么多点；模型细不细看三角面数（最多 6 万个顶点、8 万个三角面，导入的 STL 3 万面以内），从方块平滑来的细节还是方块那一档。
                </span>
              )}
            </div>
            {factoryResetRow}
            {isLarge && (
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-xs font-semibold leading-5 text-[var(--dim)]">
                  {three.syncViews ? "联动开着：改哪边，另一边跟着变" : "联动关着：两边各改各的，改一边另一边保持不变"}
                </p>
              </div>
            )}
            <div className="flex gap-1" aria-label="像素和平滑切换">
              <button type="button" aria-pressed={threeView === "voxel"} className={`${ctxBtn} flex-1 ${threeView === "voxel" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={showPixel3d}>
                像素方块
              </button>
              <button type="button" aria-pressed={threeView === "smooth"} className={`${ctxBtn} flex-1 ${threeView === "smooth" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={showSmooth3d}>
                平滑现实
              </button>
              {three.model && (
                <button type="button" aria-pressed={threeView === "model"} className={`${ctxBtn} flex-1 ${threeView === "model" ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => { setThreeView("model"); setThreeTool("rotate"); }}>
                  原模型
                </button>
              )}
            </div>
            <p className="text-xs font-semibold text-[var(--dim)]">
              {threeView === "voxel"
                ? `像素3D · ${three.voxels.length}/${MAX_VOXELS} 个方块${three.model ? ` · 原模型「${three.model.name}」还留着` : ""}`
                : threeView === "smooth"
                  ? `平滑版 · 方块 ${three.voxels.length} 个还留着，切回像素方块接着改`
                  : `原模型 · ${three.model?.name ?? ""}，跟 Sunny 说改哪里，或体素化了自己改`}
            </p>
            {threeBusy && <p role="status" className="text-xs font-bold text-[var(--accent)]">{threeBusy}</p>}
            {threeView === "voxel" && (
              <>
                {blockHotbar}
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" aria-pressed={threeSymmetry} className={`${ctxBtn} px-2.5 ${threeSymmetry ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`} onClick={() => setThreeSymmetry(!threeSymmetry)}>
                    对称搭
                  </button>
                  <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5 disabled:opacity-35`} disabled={!three.voxels.length} onClick={copyTopLayer}>
                    复制顶层
                  </button>
                  <button
                    type="button"
                    className={`${ctxBtn} bg-[var(--bg)] px-2.5`}
                    onClick={() => {
                      const voxels = pixelToVoxels(pixelRef.current);
                      if (!voxels.length) setNotice("像素2D还是空的，先去像素2D画一个人物");
                      else {
                        commitThree({ ...threeRef.current, voxels, voxelsFromModel: false, view: "voxel" });
                        setNotice("像素2D站起来了，拖动转着看，再往上搭");
                      }
                    }}
                  >
                    像素2D变立体
                  </button>
                </div>
                <button type="button" className="h-10 w-full rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)] disabled:opacity-35" disabled={!three.voxels.length} onClick={smoothNow}>
                  一键平滑成现实物品
                </button>
              </>
            )}
            <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={ctxLabel}>体素粗细</span>
                {([[16, "粗 16"], [24, "中 24"], [32, "细 32"]] as [number, string][]).map(([res, label]) => (
                  <button
                    key={res}
                    type="button"
                    aria-label={`体素粗细 ${label}`}
                    aria-pressed={voxelRes === res}
                    className={`${ctxBtn} px-2.5 ${voxelRes === res ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
                    onClick={() => setVoxelRes(res)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={placeEarphone}>
                  放入耳机支架
                </button>
                <label className={`${ctxBtn} inline-flex cursor-pointer items-center bg-[var(--bg)] px-2.5`}>
                  导入 STL 模型
                  <input
                    type="file"
                    accept=".stl,model/stl"
                    aria-label="导入 STL 模型文件"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void importStl(f); e.target.value = ""; }}
                  />
                </label>
                <label className={`${ctxBtn} inline-flex cursor-pointer items-center bg-[var(--bg)] px-2.5`}>
                  照片变方块
                  <input
                    type="file"
                    accept="image/*"
                    aria-label="选一张照片变成像素方块"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void photoToVoxels(URL.createObjectURL(f)); e.target.value = ""; }}
                  />
                </label>
                {photoState.data?.current?.imageUrl && (
                  <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => void photoToVoxels(photoState.data?.current?.imageUrl ?? "")}>
                    照片区那张变方块
                  </button>
                )}
              </div>
              {three.model && (
                <>
                  <button type="button" className="h-10 w-full rounded-lg bg-[var(--accent)] text-sm font-bold text-[var(--on-accent)]" onClick={() => voxelizeModelNow()}>
                    把「{three.model.name}」体素化成像素风格
                  </button>
                  <div className="grid grid-cols-5 gap-1">
                    {([
                      ["左移", () => patchModel({ x: Math.max(currentThreeBounds.minX, (three.model?.x ?? 0) - 1) })],
                      ["右移", () => patchModel({ x: Math.min(currentThreeBounds.maxX, (three.model?.x ?? 0) + 1) })],
                      ["前移", () => patchModel({ z: Math.min(currentThreeBounds.maxZ, (three.model?.z ?? 0) + 1) })],
                      ["后移", () => patchModel({ z: Math.max(currentThreeBounds.minZ, (three.model?.z ?? 0) - 1) })],
                      ["左转", () => patchModel({ rotY: (three.model?.rotY ?? 0) + Math.PI / 12 })],
                      ["右转", () => patchModel({ rotY: (three.model?.rotY ?? 0) - Math.PI / 12 })],
                      ["放大", () => patchModel({ scale: Math.min(4, (three.model?.scale ?? 1) * 1.15) })],
                      ["缩小", () => patchModel({ scale: Math.max(0.2, (three.model?.scale ?? 1) / 1.15) })],
                      ["换色", () => patchModel({ color })],
                      [three.model.tilt ? "立起来" : "躺倒", () => patchModel({ tilt: !three.model?.tilt })],
                    ] as [string, () => void][]).map(([label, fn]) => (
                      <button key={label} type="button" aria-label={`模型${label}`} className={`${isLarge ? "h-9 text-xs" : "h-8 text-[11px]"} rounded-lg bg-[var(--bg)] font-bold`} onClick={fn}>{label}</button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={`${ctxBtn} bg-[var(--bg)] px-2.5`}
                    onClick={() => {
                      commitThree({ ...threeRef.current, model: null, view: threeRef.current.voxels.length ? "voxel" : "smooth" });
                      setNotice("模型拿掉了，点撤销能找回来");
                    }}
                  >
                    拿掉模型
                  </button>
                </>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setCameraReset(cameraReset + 1)}>复位视角</button>
                <span className="min-w-0 flex-1 text-[11px] font-semibold text-[var(--dim)]">
                  导出在下面：打印 STL/3MF，游戏 GLB/OBJ，尺寸能调
                </span>
              </div>
            </div>
          </div>
        )}
    </div>
  );
  const actionControls = (
        <div className={isLarge ? "flex flex-col gap-2" : "flex gap-2"}>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => (isEmpty ? setNotice("画板还是空的，先画点什么吧") : save.mutate())}
            className={`${isLarge ? "h-12 px-6 text-base" : "h-9 px-4 text-sm"} rounded-xl bg-[var(--bg)] font-bold disabled:opacity-50`}
          >
            {save.isPending ? "保存中…" : "保存"}
          </button>
          <div className="flex min-w-0 flex-1 gap-2">
            {mode === "sketch" && (
              <label className={`${isLarge ? "h-12 text-base" : "h-9 text-sm"} flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg)] px-3 font-bold ${importBusy ? "opacity-50" : ""}`}>
                {importBusy ? "导入中…" : "导入"}
                <input
                  type="file"
                  aria-label="导入图片到涂画"
                  className="sr-only"
                  disabled={importBusy}
                  accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/svg+xml,image/avif,image/x-icon,image/heic,image/heif,image/tiff,.png,.jpg,.jpeg,.jfif,.webp,.gif,.bmp,.svg,.avif,.ico,.heic,.heif,.tif,.tiff,.pdf,.pptx,.ppt"
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importSketchImage(f); }}
                />
              </label>
            )}
            <button type="button" onClick={() => openExport()} className={`${isLarge ? "h-12 text-base" : "h-9 text-sm"} min-w-0 flex-1 rounded-xl bg-[var(--accent)] px-3 font-bold text-[var(--on-accent)]`}>
              导出
            </button>
          </div>
          <button type="button" onClick={openVideo} className={`${isLarge ? "h-12 text-base" : "h-9 px-4 text-sm"} rounded-xl bg-[var(--bg)] font-bold`}>
            视频区
          </button>
        </div>
  );
  const pixelToolsPanel = (
    <PixelToolsSheet
      doc={pixel}
      color={color}
      symmetry={symmetry}
      pixelPerfect={pixelPerfect}
      onion={onion}
      ditherPattern={ditherPattern}
      onColor={setColor}
      onSymmetry={setSymmetry}
      onPixelPerfect={setPixelPerfect}
      onOnion={setOnion}
      onDitherPattern={setDitherPattern}
      onPickTool={(tool) => { setPixelTool(tool); setSheet(null); }}
      onCommit={commitPixel}
      onChange={(doc) => { setPixel(doc); scheduleAutosave("pixel"); }}
      onExportGif={() => openExport("gif")}
      onNotice={setNotice}
    />
  );


  // The bottom options, one set for all four areas: on a phone two short
  // rows (colour + this area's frequent options, then 工具 / 图层 or the
  // current tool / 撤销 / 重做 / 全屏), on a large screen — computer,
  // iPad, iPad Pro — the same buttons in one row. Every button is h-9 so
  // the two phone rows take little screen. 3D precision is NOT here: it
  // lives only in the content area's bottom-left readout.
  const bottomBtn = "h-9 shrink-0 rounded-lg bg-[var(--bg)] px-2 text-[13px] font-bold disabled:opacity-35";
  const bottomColor = mode === "three" ? compactColors : <ColorButton color={color} onColor={setColor} compact />;
  const pickedTools = commonTools[commonArea].flatMap((id) => areaTools.filter((t) => t.id === id));
  // 用户自选工具栏: no cap on picks. Up to six share the row; past six each
  // button is exactly a sixth of the row, so the leftmost six show by
  // default and the rest are a sideways swipe away.
  const commonToolBtn = (active: boolean) =>
    `flex h-9 items-center justify-center gap-0.5 whitespace-nowrap rounded-lg px-0.5 text-[11px] font-bold ${pickedTools.length > COMMON_TOOL_VISIBLE ? "w-[calc((100%_-_30px)/6)] shrink-0" : `min-w-0 flex-1 ${isLarge ? "max-w-[76px]" : ""}`} ${active ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`;
  const bottomFrequent = (
    <div
      aria-label="用户自选工具栏，默认显示最左边六个，更多左右滑动"
      className={`flex min-w-0 flex-1 gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${isLarge ? "max-w-[486px]" : ""}`}
    >
      {pickedTools.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-label={`用户自选工具栏${t.label}`}
          aria-pressed={t.active}
          className={commonToolBtn(t.active)}
          onClick={t.run}
        >
          <Icon name={t.icon} />{t.label}
        </button>
      ))}
    </div>
  );
  const bottomMiddle = mode === "three" ? (
    <>
      <span role="status" className={`truncate text-center text-xs font-bold text-[var(--dim)] ${isLarge ? "w-16 shrink-0" : "min-w-0 flex-1"}`}>
        {THREE_TOOLS.find((t) => t.id === threeTool)?.label ?? ""}
      </span>
      {syncSwitch}
    </>
  ) : (
    <>
      <LayerButton
        name={mode === "pixel" ? pixelCurrent.name : sketchCurrent.name}
        onClick={() => { setDrawerOpen(false); setSheet("layers"); }}
        className={`h-9 min-w-0 flex-1 ${isLarge ? "max-w-56" : ""}`}
      />
    </>
  );
  const toolsButton = (
    <button
      type="button"
      aria-label={`${resetArea}工具`}
      aria-expanded={drawerOpen}
      onClick={() => setDrawerOpen(!drawerOpen)}
      className="h-9 shrink-0 rounded-lg bg-[#1b2537] px-3 text-[13px] font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
    >
      工具 {drawerOpen ? "▾" : "▴"}
    </button>
  );
  const openHistory = () => {
    setHistoryFrom({ mode, view: threeView, label: resetArea });
    setDrawerOpen(false);
    setSheet("history");
  };
  const returnFromHistory = () => {
    const from = historyFrom;
    setSheet(null);
    if (!from) return;
    if (from.mode !== mode) switchMode(from.mode);
    if (from.mode === "three" && threeView !== from.view) setThreeView(from.view);
  };
  const bottomActions = (
    <>
      <button type="button" className={bottomBtn} onClick={undo} disabled={!canUndo}>撤销</button>
      <button type="button" className={bottomBtn} onClick={redo} disabled={!canRedo}>重做</button>
      <button
        type="button"
        aria-label="历史记录"
        className={bottomBtn}
        onClick={openHistory}
      >
        历史记录
      </button>
    </>
  );

  // Every area is a tab panel in this one screen — the tab bar never leaves,
  // so no area (AI图 included) can trap the user on a sub-page.
  const aiPanel = (
    // No AI图 heading (the tab bar already says it): the current picture
    // sits right under the tab bar at full width, its own actions tight under
    // it, then the prompt and generation controls, and every picture ever
    // generated as a thumbnail grid below. With no current picture, nothing
    // is reserved at the top.
    <div className="h-full overflow-y-auto pb-safe">
      <div className="mx-auto max-w-3xl">
        {ai.data?.current?.imageUrl && (
          <AiRetryImage key={ai.data.current.id} src={ai.data.current.imageUrl} alt={ai.data.current.prompt} className="block h-auto w-full bg-white" />
        )}
        <div className="px-3 pb-3 pt-1.5">
          <div className="rounded-2xl bg-[var(--surface)] p-3">
          {ai.data?.current?.imageUrl && (
            <div>
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" disabled={aiLinkBusy} className={`${chipBtn(false)} disabled:opacity-50`} onClick={() => ai.data?.current && putAiOnBoard(ai.data.current, "draw")}>
                  放到画板继续画
                </button>
                <button type="button" disabled={aiLinkBusy} className={`${chipBtn(false)} disabled:opacity-50`} onClick={() => ai.data?.current && putAiOnBoard(ai.data.current, "trace")}>
                  半透明描摹
                </button>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <span className={ctxLabel}>转像素</span>
                {[16, 32, 64].map((n) => (
                  <button key={n} type="button" aria-label={`转成 ${n} 像素`} aria-pressed={convertSize === n} className={chipBtn(convertSize === n)} onClick={() => setConvertSize(n)}>
                    {n}
                  </button>
                ))}
                <button
                  type="button"
                  className="h-10 flex-1 rounded-lg bg-[#1b2537] text-sm font-bold text-white dark:bg-[#eef2f8] dark:text-[#1b2537]"
                  onClick={() => ai.data?.current && aiToPixel(ai.data.current)}
                >
                  一键转像素2D
                </button>
              </div>
            </div>
          )}
          <AiLinkPanel
            on={aiLink}
            busy={aiLinkBusy}
            message={aiLinkMsg}
            layers={sketch.layers.map((l) => ({ id: l.id, name: l.name }))}
            layerId={aiLinkLayerId}
            onToggle={() => void toggleAiLink()}
            onLayerChange={(id) => void changeAiLinkLayer(id)}
          />

          <div className="mt-4 flex min-h-9 items-center gap-2">
            <label className="min-w-0 flex-1 text-sm font-semibold text-[var(--dim)]" htmlFor="ai-prompt">提示词</label>
            <button
              type="button"
              disabled={(!aiPrompt && !ai.data?.current) || clearAi.isPending || generateAi.isPending}
              onClick={() => clearAi.mutate(aiCurrentNow())}
              className="h-9 shrink-0 rounded-lg bg-[var(--bg)] px-3 text-sm font-bold text-[#c93232] disabled:opacity-35 dark:text-[#ff8a8a]"
            >
              {clearAi.isPending ? "正在清空…" : "清空提示词"}
            </button>
          </div>
          <textarea
            id="ai-prompt"
            {...FIELDS.updateAiPrompt.prompt}
            value={aiPrompt}
            rows={3}
            disabled={clearAi.isPending}
            placeholder="比如：一个戴红围巾的像素小机器人，站在雪地里"
            onChange={(e) => {
              setAiPrompt(e.target.value);
              syncAi(e.target.value, aiStyle, aiSize);
            }}
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base text-[var(--text)] disabled:opacity-60"
          />
          <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
            {sameAiCount
              ? `这个提示词已经生成过 ${sameAiCount} 张。再生成像抽卡一样换一种效果，前面的不会被覆盖，都在下方历史里。`
              : "提示词会自动同步，也可以直接在聊天里跟 Sunny 说需求。不用弹窗：点历史、再生成或清空之前，当前提示词和图会先自动放进临时文件夹，不会丢，默认 7 天内能从下方历史选回来；清空时上面当前效果也会一起收起。"}
          </p>

          <div className="mt-3 space-y-1.5">
            <div className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 text-sm font-semibold text-[var(--dim)]">风格</span>
              <div className="grid min-w-0 flex-1 grid-cols-4 gap-1.5">
                {([["pixel", "像素2D"], ["product", "产品草图"], ["three", "3D效果"], ["illustration", "插画"]] as [AiStyle, string][]).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={aiStyle === v}
                    className={optionChip(aiStyle === v)}
                    onClick={() => { setAiStyle(v); syncAi(aiPrompt, v, aiSize); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 text-sm font-semibold text-[var(--dim)]">尺寸</span>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1.5">
                {([["square", "方形"], ["portrait", "竖图"], ["landscape", "横图"]] as [AiSize, string][]).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={aiSize === v}
                    className={optionChip(aiSize === v)}
                    onClick={() => { setAiSize(v); syncAi(aiPrompt, aiStyle, v); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {aiError && <p role="alert" className="mt-3 text-sm font-semibold text-[#e23b3b]">{aiError}</p>}
          <button
            type="button"
            disabled={!aiPromptTrimmed || generateAi.isPending || clearAi.isPending}
            onClick={() => generateAi.mutate()}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
          >
            {generateAi.isPending && <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />}
            {aiGenerateLabel}
          </button>

          {compareId != null && ai.data?.current?.imageUrl && (
            <div className="mt-5">
              <p className="text-sm font-bold">对比</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {([
                  ["拿来对比的", ai.data.history.find((h) => h.id === compareId)],
                  ["当前这张", ai.data.current],
                ] as [string, AiImage | undefined][]).map(([label, image]) => (
                  <figure key={label}>
                    {image?.imageUrl && (
                      <AiRetryImage src={image.imageUrl} alt={`${label}：${image.prompt}`} className="aspect-square w-full rounded-lg bg-white object-cover" />
                    )}
                    <figcaption className="mt-1 text-xs text-[var(--dim)]">
                      <span className="font-bold text-[var(--text)]">{label}</span> {image?.prompt}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

          {ai.data && ai.data.history.length > 0 && (
            <div className="mt-5 border-t border-[var(--border)] pt-3">
              <p className="text-sm font-bold">生成历史 · {ai.data.history.length} 条</p>
              <p className="mt-0.5 text-xs leading-5 text-[var(--dim)]">
                每条都是生成的内容和当时的提示词一起。点一条直接换、不用弹窗：换之前当前提示词和图先自动放进临时文件夹，不会丢，默认 7 天内能选回来；想长留就去素材管理提到其他文件夹或收藏。
              </p>
              <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                {ai.data.history.map((image) => {
                  const selected = ai.data?.current?.id === image.id;
                  const historyState = aiHistoryState(image);
                  return (
                    <div
                      key={image.id}
                      className={`min-w-0 rounded-xl bg-[var(--bg)] p-1.5 ${selected ? "ring-2 ring-[var(--accent)]" : ""}`}
                    >
                      <button
                        type="button"
                        aria-label={`选中这张 AI 历史图：${image.prompt}`}
                        aria-pressed={selected}
                        disabled={historyState.alreadyCurrent || restoreAi.isPending || clearAi.isPending || generateAi.isPending}
                        onClick={() => chooseAiHistory(image)}
                        className="relative block w-full overflow-hidden rounded-lg disabled:cursor-default"
                      >
                        {image.imageUrl ? (
                          <AiRetryImage src={image.imageUrl} alt="" lazy className="block aspect-square w-full bg-white object-cover" />
                        ) : (
                          <span className="flex aspect-square w-full items-center justify-center bg-white px-1 text-center text-[11px] font-semibold text-[#5b6b80]">{image.saved_current ? "覆盖前提示词" : "图片读不到"}</span>
                        )}
                        {selected && (
                          <span className="absolute left-1 top-1 rounded-md bg-[var(--accent)] px-1.5 py-0.5 text-[11px] font-bold leading-4 text-[var(--on-accent)]">已选</span>
                        )}
                      </button>
                      <p className="mt-1.5 line-clamp-2 min-h-8 text-[11px] font-semibold leading-4">{image.prompt}</p>
                      <p className="mt-0.5 text-[10px] leading-4 text-[var(--dim)]">
                        {new Date(image.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                        {image.saved_current ? " · 覆盖前留下的" : ""}
                      </p>
                      {ai.data?.current?.imageUrl && image.imageUrl && (
                        <button
                          type="button"
                          aria-label={`拿这张 AI 历史图和当前图对比：${image.prompt}`}
                          disabled={selected}
                          onClick={() => setCompareId(image.id)}
                          className="mt-1 h-8 w-full rounded-lg bg-[var(--surface)] text-xs font-bold text-[var(--text)] disabled:opacity-40"
                        >
                          {selected ? "当前这张" : "对比"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
  const videoPanel = (
        <div ref={videoPageRef} className="h-full overflow-y-auto bg-[var(--bg)] pb-safe text-[var(--text)]">
          <div className="mx-auto max-w-3xl px-3 py-3">

            {pendingVideos.length > 0 && (
              <p role="status" className="mt-2 flex items-start gap-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm leading-6">
                <span className="mt-2 h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--accent)]" aria-hidden="true" />
                <span>
                  <span className="font-bold">新版正在生成中{pendingVideos.length > 1 ? `（${pendingVideos.length} 个）` : ""}。</span>
                  已经发给 Sunny 了，通常要等一会儿；可以回去继续画，好了这里会自己更新。
                  {shownVideo ? "下面先看已经做好的上一版。" : ""}
                </span>
              </p>
            )}
            {failedNewestVideo && (
              <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6 text-[#e23b3b]">
                最新一版没生成出来：{failedNewestVideo.video?.error || "动作提示词还在，请再试一次。"}
                {shownVideo ? "下面是已经做好的上一版。" : ""}
              </p>
            )}

            {shownVideo?.video?.url && (
              <div className="mt-3">
                <h3 className="text-base font-bold">
                  {shownVideo.id === latestDoneVideo?.id ? "最新做好的视频" : "正在看这一版"}
                </h3>
                <div className="mt-2">
                  <VideoPlayer key={shownVideo.id} url={shownVideo.video.url} title={shownVideo.title} poster={shownVideo.imageUrl} />
                </div>
              </div>
            )}

            <div className="mt-4">
              <div className="flex items-center gap-2">
                <h3 className="flex-1 text-sm font-bold text-[var(--dim)]">动作提示词</h3>
                {videoPromptOpen && (
                  <button type="button" className={smallBtn} onClick={() => setVideoPromptOpen(false)}>收起</button>
                )}
              </div>
              {videoPromptOpen ? (
                <textarea
                  {...FIELDS.requestVideo.prompt}
                  id="video-prompt"
                  aria-label="动作提示词"
                  value={videoPrompt}
                  rows={4}
                  autoFocus
                  placeholder="比如：让小孩跑起来，最后挥手打招呼"
                  onChange={(e) => { setVideoPrompt(e.target.value); syncVideo(e.target.value, videoSource); }}
                  className="mt-1.5 max-h-44 w-full overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-base text-[var(--text)]"
                />
              ) : (
                <button
                  type="button"
                  aria-label="编辑动作提示词"
                  onClick={() => setVideoPromptOpen(true)}
                  className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-left"
                >
                  <span className={`line-clamp-2 text-base leading-6 ${videoPrompt.trim() ? "text-[var(--text)]" : "text-[var(--dim)]"}`}>
                    {videoPrompt.trim() || "点这里写动作，比如：让小孩跑起来，最后挥手打招呼"}
                  </span>
                  <span className="mt-1 block text-xs font-bold text-[var(--accent)]">点这里编辑提示词</span>
                </button>
              )}
              <p className="mt-1 text-xs leading-5 text-[var(--dim)]">可以自己编辑，也可以直接跟 Sunny 说怎么改；Sunny 改好后这里会自己更新，再点重新生成。</p>
            </div>

            <h3 className="mt-6 text-base font-bold">{videos.length ? "重新生成" : "做个视频"}</h3>
            <p className="mt-1 text-sm leading-6 text-[var(--dim)]">选一幅画，用上面的提示词让它动起来。重新生成成功后会覆盖同一幅画的旧视频，只保留最新一条；收藏过的视频不会自动删除。</p>

            <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">来源画作</h3>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {([["sketch", "当前涂画"], ["pixel", "当前像素"], ["three", "当前 3D"], ["ai", "AI图"], ["drawing", "素材管理"]] as [VideoSourceKind, string][]).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={videoSource.kind === kind}
                  className={chipBtn(videoSource.kind === kind)}
                  onClick={() => chooseVideoSource({ kind, id: kind === "drawing" ? videoSource.id : null })}
                >
                  {label}
                </button>
              ))}
            </div>
            {videoSource.kind === "drawing" && (
              <div className="mt-2 grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                {(drawings.data?.drawings ?? []).filter((d) => !d.trashed_at && d.mode !== "video" && d.mode !== "audio").map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    aria-label={`选 ${d.title} 做视频`}
                    aria-pressed={videoSource.id === d.id}
                    className={`overflow-hidden rounded-lg border-2 bg-white ${videoSource.id === d.id ? "border-[#e4572e]" : "border-[var(--border)]"}`}
                    onClick={() => chooseVideoSource({ kind: "drawing", id: d.id })}
                  >
                    {d.imageUrl
                      ? <img src={d.imageUrl} alt="" className="aspect-square w-full object-contain [image-rendering:pixelated]" />
                      : <span className="flex aspect-square w-full items-center justify-center px-1 text-center text-[10px] text-[#5b6b80]">{d.title}</span>}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3 flex items-start gap-3 rounded-2xl bg-[var(--surface)] p-3">
              {videoSourceInfo.thumb
                ? <img src={videoSourceInfo.thumb} alt={`来源画作：${videoSourceInfo.title}`} className="h-28 w-24 shrink-0 rounded-lg bg-white object-contain [image-rendering:pixelated]" />
                : <span className="flex h-28 w-24 shrink-0 items-center justify-center rounded-lg bg-white px-2 text-center text-xs text-[#5b6b80]">还没有图</span>}
              <div className="min-w-0 flex-1">
                <p className="font-bold">{videoSourceInfo.title}</p>
                <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
                  {videoSourceInfo.note || "就用这幅的最新样子生成。视频默认短时长、适中分辨率，省空间。"}
                </p>
              </div>
            </div>

            {videoError && <p role="alert" className="mt-2 text-sm font-semibold text-[#e23b3b]">{videoError}</p>}
            <button
              type="button"
              disabled={startVideo.isPending}
              onClick={() => {
                if (videoSourceInfo.empty) { setVideoError(videoSourceInfo.note || "先选一幅画。"); return; }
                if (!videoPrompt.trim()) { setVideoError("先写一句动作，比如让小孩跑起来。"); return; }
                startVideo.mutate();
              }}
              className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
            >
              {startVideo.isPending ? "正在发给 Sunny…" : videos.length ? "按提示词重新生成" : "生成视频"}
            </button>

            {videos.length > 0 && (
              <p className="mt-2 pb-4 text-xs leading-5 text-[var(--dim)]">同一幅画只留最新一条视频；收藏过的不会自动删除，和别的画的视频一起在「素材管理」里。</p>
            )}
          </div>
        </div>
  );
  const settingsPanel = (
<div className="h-full overflow-y-auto pb-safe"><div className="mx-auto max-w-3xl px-3 py-3">
      <DeviceSettings state={deviceState} thisId={thisDeviceId} onState={setDeviceState} />
      <section aria-label="坐标小字" className="mt-2 rounded-2xl bg-[var(--surface)] p-3">
        <p className="text-sm font-bold">左下角坐标字号</p>
        <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
          涂画、像素2D、3D和像素3D左下角的操作坐标与当前尺寸（坐标在前、大小在后），默认很小；看不清可以调大。这个字号只是本机临时显示参数，不写进作品，也不改变其他设备。
        </p>
        <div className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6" role="group" aria-label="选坐标字号">
          {[8, 10, 12, 14, 16, 18].map((size) => (
            <button
              key={size}
              type="button"
              aria-label={`坐标字号 ${size} 像素${size === 10 ? "，默认" : ""}`}
              aria-pressed={coordinateFontSize === size}
              className={chipBtn(coordinateFontSize === size)}
              onClick={() => setCoordinateFontSize(size)}
            >
              {size}{size === 10 ? " 默认" : ""}
            </button>
          ))}
        </div>
        <p role="status" className="mt-2 font-mono font-semibold text-[var(--dim)]" style={{ fontSize: coordinateFontSize, lineHeight: 1.35 }}>
          预览：x:3,y:5,z:-2/32×32×32
        </p>
      </section>
      <div className="mt-2 rounded-2xl bg-[var(--surface)] p-3">
          <p className="text-sm font-bold">临时文件夹保留多久</p>
          <p className="mt-1 text-sm leading-6 text-[var(--dim)]">
            临时文件夹就是垃圾桶：新建和随手画的先放这里，任何区点了删除的内容也整份进这里、标上已删除，默认 7 天内能从素材管理找回或提到其他文件夹，没提走才自动删除。保留期限是每个文件夹自己的属性：自己建的默认永久，在素材管理里能逐个改成 7 天、30 天或永久。没删过的收藏、正在打开的画和底图层原图不自动删。
          </p>
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {([3, 7, 14, 30, 90, 0] as number[]).map((d) => (
              <button
                key={d}
                type="button"
                aria-label={d ? `保留 ${d} 天` : "不自动删"}
                aria-pressed={retentionDays === d}
                disabled={retentionMutation.isPending}
                className={chipBtn(retentionDays === d)}
                onClick={() => retentionMutation.mutate(d)}
              >
                {d ? `${d} 天` : "不自动删"}
              </button>
            ))}
          </div>
          <button type="button" className="mt-4 h-11 w-full rounded-xl bg-[var(--bg)] text-base font-bold" onClick={() => setSheet("gallery")}>
            素材管理：文件夹、大小、收藏、下载、清理
          </button>
</div></div></div>
  );
  const openAsset = (d: Summary) => {
        // Opening something out of the 临时文件夹 bin is fetching it
        // back. A live frame is copied into 照片区 first (the copy is the
        // retrieval), then the frame itself comes out of the bin too.
        void (async () => {
          if (d.trashed_at && d.mode !== "liveframe") {
            await api.restoreDrawings({ ids: [d.id] }).catch(() => undefined);
            void queryClient.invalidateQueries({ queryKey: ["drawings"] });
            void queryClient.invalidateQueries({ queryKey: ["storage"] });
          }
          if (d.mode === "photo") void api.openPhoto({ id: d.id }).then((r) => { void queryClient.invalidateQueries({ queryKey: ["photo"] }); setSheet("photo"); handlePhotoLinkResult(r.link); });
          else if (d.mode === "liveframe") void api.openLiveFrameInPhoto({ id: d.id })
            .then(async (r) => {
              if (d.trashed_at) await api.restoreDrawings({ ids: [d.id] }).catch(() => undefined);
              void queryClient.invalidateQueries({ queryKey: ["photo"] }); void queryClient.invalidateQueries({ queryKey: ["drawings"] }); setSheet("photo"); handlePhotoLinkResult(r.link);
            })
            .catch((e: unknown) => setNotice(e instanceof Error ? e.message : "这一帧没放进照片区，请再试一次。"));
          else if (d.mode === "audio") void api.openAudio({ id: d.id }).then(() => { void queryClient.invalidateQueries({ queryKey: ["audio"] }); setSheet("audio"); });
          else if (d.mode === "voicepack") void api.selectVoicePack({ id: d.id }).then(() => { void queryClient.invalidateQueries({ queryKey: ["audio"] }); setSheet("audio"); });
          else if (d.mode === "image") {
            // An AI record opened from 素材管理 is picked straight back
            // into AI图 (current content auto-filed in the 临时文件夹
            // first, no popup); other image works keep the viewer.
            const { drawing } = await api.getDrawing({ id: d.id }).catch(() => ({ drawing: null }));
            let isAi = false;
            try { isAi = !!drawing && (JSON.parse(drawing.document) as { ai?: boolean }).ai === true; } catch { /* viewer below */ }
            if (isAi) { setSheet("ai"); restoreAi.mutate({ id: d.id, current: aiCurrentNow() }); }
            else setViewer(d.trashed_at ? { ...d, trashed_at: null } : d);
          }
          else if (d.mode === "video") setViewer(d.trashed_at ? { ...d, trashed_at: null } : d);
          else openDrawing.mutate({ id: d.id });
        })();
  };
  const galleryPanel = (
    <Suspense fallback={zoneLoading}>
    <AssetManager
      drawings={drawings.data?.drawings ?? []}
      loading={drawings.isPending}
      error={drawings.isError}
      onRetry={() => void drawings.refetch()}
      storage={storage.data}
      notice={notice}
      onNotice={setNotice}
      onOpen={openAsset}
      onView={setViewer}
      onRenamed={(id, title) => {
        (["sketch", "pixel", "three"] as Mode[]).forEach((m) => {
          if (metaRefs.current[m].id === id) setMeta(m, { id, title });
        });
      }}
      onNew={(m) => void newDrawing(m)}
      onDeleted={handleDeleted}
      beforeChange={() => enqueue(flushAllAutosaves)}
      openTempNonce={openTempNonce}
    />
    </Suspense>
  );
  // 看大图 / 播放 is a panel under the tab bar too, never a full-screen
  // sub-page: closing it lands back in the area it was opened from.
  const viewerPanel = liveViewer ? (
    <div className="h-full overflow-y-auto bg-[#121926] pb-safe text-white">
          <div className="mx-auto max-w-2xl px-3 py-3">
            <div className="flex items-center gap-2">
              <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{liveViewer.title}</h2>
              {!liveViewer.video && liveViewer.imageUrl && (
                <a href={liveViewer.imageUrl} download={`${liveViewer.title}.png`} className="flex h-9 shrink-0 items-center rounded-lg bg-white/15 px-3 text-sm font-bold">
                  下载图片
                </a>
              )}
            <button type="button" aria-label="关上大图" onClick={() => setViewer(null)} className="h-9 shrink-0 rounded-lg bg-white/15 px-3 text-sm font-bold">关上</button>
            </div>
            {liveViewer.note && <p className="mt-2 text-sm text-white/70">{liveViewer.note}</p>}
            {liveViewer.video ? (
              <div className="mt-3">
                <p className="mb-2 text-sm text-white/70">动作：{liveViewer.video.prompt}</p>
                {liveViewer.video.status === "done" && liveViewer.video.url ? (
                  <VideoPlayer key={liveViewer.id} url={liveViewer.video.url} title={liveViewer.title} poster={liveViewer.imageUrl} />
                ) : liveViewer.video.status === "failed" ? (
                  <p role="alert" className="rounded-xl bg-white/10 px-3 py-3 text-sm font-semibold leading-6">{liveViewer.video.error || "视频没生成出来，请回去再生成一次。"}</p>
                ) : (
                  <p role="status" className="rounded-xl bg-white/10 px-3 py-3 text-sm leading-6">Sunny 正在生成视频，好了这里会自己更新。</p>
                )}
              </div>
            ) : (
              liveViewer.imageUrl && <img src={liveViewer.imageUrl} alt={liveViewer.title} className="mt-3 w-full rounded-xl bg-white [image-rendering:pixelated]" />
            )}
          </div>
        </div>
  ) : null;
  const areaPanel =
    viewerPanel ?? (
    sheet === "ai" ? aiPanel
    : sheet === "video" ? videoPanel
    : sheet === "settings" ? settingsPanel
    : sheet === "gallery" ? galleryPanel
    : sheet === "history" ? (
      <HistoryPanel drawings={drawings.data?.drawings ?? []} storage={storage.data} onOpen={openAsset} onGoAssets={() => setSheet("gallery")} fromLabel={historyFrom?.label ?? resetArea} onBack={returnFromHistory} />
    )
    : sheet === "photo" ? (
      <Suspense fallback={zoneLoading}>
      <PhotoBoard
        onTrace={(id) => void tracePhoto(id)}
        onEditInSketch={(id) => void tracePhoto(id, true)}
        sketchLayers={sketch.layers.map((l) => ({ id: l.id, name: l.name }))}
        photoLinkLayerId={photoLinkLayerId}
        onPhotoLinkLayerChange={(id) => void changePhotoLinkLayer(id)}
        onVideo={(id) => { chooseVideoSource({ kind: "drawing", id }); setVideoError(""); setSheet("video"); }}
        photoLink={photoLink}
        photoLinkBusy={photoLinkBusy}
        photoLinkMessage={photoLinkMsg}
        onTogglePhotoLink={() => void togglePhotoLink()}
        onPhotoLinkResult={(link) => { handlePhotoLinkResult(link); }}
        onOpenTemp={() => { setOpenTempNonce((n) => n + 1); setSheet("gallery"); }}
      />
      </Suspense>
    )
    : sheet === "help" ? <Suspense fallback={zoneLoading}><HelpPanel version={APP_VERSION} /></Suspense>
    : sheet === "audio" ? <Suspense fallback={zoneLoading}><AudioBoard /></Suspense>
    : sheet === "live" ? (
      <Suspense fallback={zoneLoading}>
      <LiveVideo onCapturing={setLiveCapturing} onGoPhoto={() => setSheet("photo")} onGoVideo={() => setSheet("video")} onPhotoLinkResult={(link) => { handlePhotoLinkResult(link); }} />
      </Suspense>
    )
    : null);

  // The one-row tab bar scrolls sideways; keep the open tab in sight by
  // moving only the bar itself, never the page under it.
  useEffect(() => {
    const bar = tabBarRef.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !tab) return;
    const left = tab.offsetLeft - bar.offsetLeft;
    if (left < bar.scrollLeft) bar.scrollTo({ left: Math.max(0, left - 4) });
    else if (left + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollTo({ left: left + tab.offsetWidth - bar.clientWidth + 4 });
    }
  }, [mode, sheet]);

  return (
    <OneScreen maxWidth={isLarge ? "100%" : "56rem"} className="bg-[var(--bg)] text-[var(--text)]">
      {(
        <>
          {/* 信息区: the topmost line, above the mode and video buttons. */}
          <div className={isLarge ? "flex items-center gap-2 px-3 pt-3" : "px-2.5 pt-1"}>
            <InfoArea
              normalItems={normalInfoItems}
              priorityItems={priorityInfoItems}
              className={isLarge ? "h-8 min-w-0 flex-1 text-sm" : "h-6 text-xs"}
            />
            {isLarge && (
              <>
                <button type="button" className={smallBtn} disabled={clearDisabled} onClick={clearBoard}>{clearLabel}</button>
              </>
            )}
          </div>
          <div className={`relative z-10 shrink-0 bg-[var(--bg)] ${isLarge ? "px-3 pt-2" : "px-2 pt-1"}`}>
            <div ref={tabBarRef} className="flex flex-nowrap gap-1 overflow-x-auto overscroll-x-contain rounded-xl bg-[var(--surface)] p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="小卓画板各区，左右滑动看更多">
              {([
                ["sketch", "涂画", () => switchMode("sketch"), mode === "sketch"],
                ["pixel", "像素2D", () => switchMode("pixel"), mode === "pixel"],
                ["three", "3D", showSmooth3d, mode === "three" && threeView !== "voxel"],
                ["pixel3d", "像素3D", showPixel3d, mode === "three" && threeView === "voxel"],
              ] as [string, string, () => void, boolean][]).map(([id, label, open, active]) => {
                // 历史记录 is not a tab: the area it was opened from keeps
                // its lit tab, so it never looks like nowhere is selected.
                const selected = sheet === "history" && historyFrom
                  ? id === (historyFrom.mode === "three" ? (historyFrom.view === "voxel" ? "pixel3d" : "three") : historyFrom.mode)
                  : !areaPanel && active;
                return (
                <button key={id} type="button" role="tab" aria-selected={selected}
                  onClick={() => { lastManualTabAtRef.current = Date.now(); setViewer(null); setSheet(null); open(); }}
                  className={`${isLarge ? "h-10 flex-1 px-3 text-sm" : "h-9 px-3.5 text-[13px]"} shrink-0 whitespace-nowrap rounded-lg font-bold ${selected ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "text-[var(--dim)]"}`}>
                  {label}
                </button>
                );
              })}
              {([
                ["ai", "AI图"], ["photo", "照片区"], ["video", "视频区"], ["audio", "音频区"],
                ["live", "实时视频"], ["gallery", "素材管理"], ["settings", "设置"], ["help", "帮助"],
              ] as ["ai" | "photo" | "video" | "audio" | "live" | "gallery" | "settings" | "help", string][]).map(([a, label]) => (
                <button key={a} type="button" role="tab" aria-selected={sheet === a} aria-label={label}
                  onClick={() => { lastManualTabAtRef.current = Date.now(); setViewer(null); if (a === "video") openVideo(); else setSheet(a); }}
                  className={`${isLarge ? "h-10 flex-1 px-3 text-sm" : "h-9 px-3.5 text-[13px]"} shrink-0 whitespace-nowrap rounded-lg font-bold ${sheet === a ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      <OneScreen.Fill className="relative min-h-0 overflow-hidden">
        {areaPanel ? <div role="tabpanel" className="h-full min-h-0">{areaPanel}</div> : isLarge ? (
          <div className={`grid h-full min-h-0 grid-rows-[minmax(0,1fr)] gap-2 px-3 pb-2 ${drawerOpen ? "grid-cols-[116px_minmax(0,1fr)_248px] min-[1024px]:grid-cols-[152px_minmax(0,1fr)_308px]" : "grid-cols-[minmax(0,1fr)_248px] min-[1024px]:grid-cols-[minmax(0,1fr)_308px]"}`}>
            {drawerOpen && (
            <aside aria-label="工具栏" className="min-h-0 space-y-3 overflow-y-auto rounded-2xl bg-[var(--surface)] p-2.5">
              <div className="flex items-center gap-1">
                <h2 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">{resetArea}工具</h2>
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2`} onClick={() => setDrawerOpen(false)}>收起</button>
              </div>
              {toolControls}
              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                {actionControls}
                <button type="button" className="h-11 w-full rounded-xl bg-[var(--bg)] text-sm font-bold" onClick={openHistory}>
                  历史记录
                </button>
                <button type="button" className="h-11 w-full rounded-xl bg-[var(--bg)] text-sm font-bold" onClick={() => setSheet("settings")}>
                  设置
                </button>
              </div>
            </aside>
            )}
            {boardArea}
            <aside aria-label="调色板和面板" className="min-h-0 space-y-4 overflow-y-auto rounded-2xl bg-[var(--surface)] p-3">
              <section className="space-y-2.5">
                <h2 className="text-sm font-bold text-[var(--dim)]">调色板</h2>
                {colorControls}
                {contextControls}
              </section>
              {mode === "pixel" && (
                <section>
                  <h2 className="text-sm font-bold text-[var(--dim)]">帧和像素工具</h2>
                  {pixelToolsPanel}
                </section>
              )}
              <section className="space-y-2 border-t border-[var(--border)] pt-3">
                <div className="flex min-h-9 items-center gap-2">
                  <h2 className="min-w-0 flex-1 text-sm font-bold text-[var(--dim)]">AI 提示词</h2>
                  <button
                    type="button"
                    disabled={(!aiPrompt && !ai.data?.current) || clearAi.isPending || generateAi.isPending}
                    onClick={() => clearAi.mutate(aiCurrentNow())}
                    className="h-9 shrink-0 rounded-lg bg-[var(--bg)] px-2.5 text-sm font-bold text-[#c93232] disabled:opacity-35 dark:text-[#ff8a8a]"
                  >
                    {clearAi.isPending ? "正在清空…" : "清空提示词"}
                  </button>
                </div>
                <textarea
                  {...FIELDS.updateAiPrompt.prompt}
                  aria-label="AI 提示词"
                  value={aiPrompt}
                  rows={3}
                  disabled={clearAi.isPending}
                  placeholder="比如：一个戴红围巾的像素小机器人"
                  onChange={(e) => { setAiPrompt(e.target.value); syncAi(e.target.value, aiStyle, aiSize); }}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-base text-[var(--text)]"
                />
                {aiError && <p role="alert" className="text-sm font-semibold text-[#e23b3b]">{aiError}</p>}
                <button
                  type="button"
                  disabled={!aiPromptTrimmed || generateAi.isPending || clearAi.isPending}
                  onClick={() => generateAi.mutate()}
                  className="h-11 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
                >
                  {aiGenerateLabel}
                </button>
                {sameAiCount > 0 && (
                  <p className="text-xs leading-5 text-[var(--dim)]">这个提示词已经生成过 {sameAiCount} 张，再生成不会覆盖前面的。</p>
                )}
                {ai.data?.current?.imageUrl && (
                  <AiRetryImage key={ai.data.current.id} src={ai.data.current.imageUrl} alt={ai.data.current.prompt} className="w-full rounded-xl bg-white" />
                )}
                <button type="button" className="h-10 w-full rounded-lg bg-[var(--bg)] text-sm font-bold" onClick={() => setSheet("ai")}>
                  风格、结果和历史缩略图
                </button>
              </section>
            </aside>
          </div>
        ) : boardArea}
      </OneScreen.Fill>

      {sunnyResult && (
        <div className="mx-3 mb-2 flex items-center gap-2 rounded-xl bg-[#fff1ea] px-3 py-2 text-[#1b2537] dark:bg-[#3a241c] dark:text-[#eef2f8]">
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-bold">{sunnyResult.showing === "sunny" ? (sunnyResult.sourceId == null ? "Sunny 画好了。" : "Sunny 改好了。") : "这是你的原画。"}</span>
            {sunnyResult.note ? ` ${sunnyResult.note}` : ""}
          </p>
          {sunnyResult.sourceId != null && (
          <button
            type="button"
            className="shrink-0 rounded-lg bg-[var(--accent)] px-2.5 py-1.5 text-xs font-bold text-[var(--on-accent)]"
            onClick={() => openDrawing.mutate({
              id: sunnyResult.showing === "sunny" ? (sunnyResult.sourceId ?? sunnyResult.polishedId) : sunnyResult.polishedId,
              keepHistory: true,
              result: { ...sunnyResult, showing: sunnyResult.showing === "sunny" ? "original" : "sunny" },
            })}
          >
            {sunnyResult.showing === "sunny" ? "看原画" : "看改后"}
          </button>
          )}
          <button type="button" aria-label="收起 Sunny 改画提示" className="shrink-0 rounded-lg bg-black/10 px-2 py-1.5 text-xs font-bold dark:bg-white/15" onClick={() => setSunnyResult(null)}>
            收起
          </button>
        </div>
      )}

      {!areaPanel && (
        <>
          {/* Bottom options, same in all four areas: a phone gets two
              short rows, a large screen one row. Selection operations
              appear above only while selecting. */}
          {!isLarge && (mode === "three" ? selectionControls : sketchSelectionControls)}
          {isLarge ? (
            <div className="relative z-20 flex shrink-0 items-center gap-1.5 bg-[var(--surface)] px-3 py-1.5" aria-label="底部选项">
              {toolsButton}
              {bottomFrequent}
              {bottomColor}
              <div className="min-w-0 flex-1" />
              {bottomMiddle}
              {bottomActions}
            </div>
          ) : (
            <div className="relative z-20 shrink-0 space-y-1 bg-[var(--surface)] px-2 pb-1.5 pt-1" aria-label="底部选项">
              <div className="flex items-center gap-1.5">
                {bottomFrequent}
              </div>
              <div className="flex items-center gap-1.5">
                {toolsButton}
                {bottomColor}
                {bottomMiddle}
                {bottomActions}
              </div>
            </div>
          )}
          {!isLarge && drawerOpen && (
            <div className="fixed inset-x-0 bottom-0 z-30 max-h-[58dvh] overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-2.5 pb-safe pt-2 shadow-[0_-8px_30px_rgba(27,37,55,0.28)]">
              <div className="mb-1.5 flex items-center">
                <h2 className="flex-1 text-sm font-bold">{resetArea}工具<span className="ml-2 text-[10px] font-semibold text-[var(--dim)]">小卓画板 {APP_VERSION} · {APP_UPDATED}</span></h2>
                <button type="button" className={`${ctxBtn} bg-[var(--bg)] px-2.5`} onClick={() => setDrawerOpen(false)}>
                  收起
                </button>
              </div>
              <div className="space-y-1.5 pb-2">
                {toolControls}
                {colorControls}
                {contextControls}
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={smallBtn} onClick={undo} disabled={!canUndo}>撤销</button>
                  <button type="button" className={smallBtn} onClick={redo} disabled={!canRedo}>重做</button>
                  <button type="button" className={smallBtn} disabled={clearDisabled} onClick={clearBoard}>{clearLabel}</button>
                  <button
                    type="button"
                    className={smallBtn}
                    onClick={openHistory}
                  >
                    历史记录
                  </button>
                  <button type="button" className={smallBtn} onClick={() => { setDrawerOpen(false); setSheet("settings"); }}>
                    设置
                  </button>
                </div>
                {actionControls}
              </div>
            </div>
          )}
        </>
      )}

      {sheet === "export" && (
        <Sheet title="导出" onClose={() => setSheet(null)}>
          <label className="block text-sm font-semibold text-[var(--dim)]" htmlFor="export-name">文件名</label>
          <input
            id="export-name"
            value={exportName}
            maxLength={80}
            onChange={(e) => setExportName(e.target.value)}
            className="mt-1 h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
          />
          <p className="mt-4 text-sm font-semibold text-[var(--dim)]">格式</p>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5">
            {(mode === "three"
              ? [["png", "PNG 截图"], ["stl", "STL"], ["3mf", "3MF"], ["obj", "OBJ"], ["glb", "GLB"]]
              : [["png", "PNG"], ["jpg", "JPG"], ["jpeg", "JPEG"], ["webp", "WebP"], ["gif", "GIF"], ["bmp", "BMP"], ["svg", "SVG"], ["pdf", "PDF"], ["pptx", "PPTX"]]
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-label={`导出 ${label}`}
                aria-pressed={exportFormat === value}
                className={chipBtn(exportFormat === value)}
                onClick={() => setExportFormat(value as AnyFormat)}
              >
                {label}
              </button>
            ))}
          </div>
          {mode !== "three" && (
            <>
              <p className="mt-4 text-sm font-semibold text-[var(--dim)]">底色</p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button type="button" aria-pressed={!exportWhite} className={chipBtn(!exportWhite)} onClick={() => setExportWhite(false)}>透明底</button>
                <button type="button" aria-pressed={exportWhite} className={chipBtn(exportWhite)} onClick={() => setExportWhite(true)}>白底</button>
              </div>
              <p className="mt-1.5 text-xs text-[var(--dim)]">JPG、JPEG、BMP、PDF、PPTX 本身不能透明，会用白底。</p>
            </>
          )}
          {mode === "pixel" && (
            <>
              <p className="mt-4 text-sm font-semibold text-[var(--dim)]">像素尺寸</p>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button type="button" aria-pressed={exportPixelSize === "original"} className={chipBtn(exportPixelSize === "original")} onClick={() => setExportPixelSize("original")}>
                  原始 {pixel.size}×{pixel.size}
                </button>
                <button type="button" aria-pressed={exportPixelSize === "large"} className={chipBtn(exportPixelSize === "large")} onClick={() => setExportPixelSize("large")}>
                  清晰放大版
                </button>
              </div>
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                放大不模糊，像素还是方方正正。{pixel.frames.length > 1 ? `GIF 会把 ${pixel.frames.length} 帧做成动画。` : ""}
              </p>
            </>
          )}
          {mode === "sketch" && exportFormat === "svg" && (
            <p className="mt-3 text-xs text-[var(--dim)]">SVG 会把笔画和形状尽量存成矢量，放大不糊。</p>
          )}
          {mode === "three" && (
            <>
              <p className="mt-3 text-xs text-[var(--dim)]">
                导出的是现在看到的{threeView === "voxel" ? "像素方块" : threeView === "smooth" ? "平滑版" : "原模型"}。
                STL、3MF 给 3D 打印机（3MF 带颜色），GLB、OBJ 带颜色直接进 Unity、Godot、Blender 做游戏，PNG 是现在的视角截图。
              </p>
              {exportFormat !== "png" && (
                <>
                  <p className="mt-4 text-sm font-semibold text-[var(--dim)]">尺寸</p>
                  <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                    <button type="button" aria-pressed={exportSizing === "print"} className={chipBtn(exportSizing === "print")} onClick={() => setExportSizing("print")}>
                      3D 打印（毫米）
                    </button>
                    <button type="button" aria-pressed={exportSizing === "game"} className={chipBtn(exportSizing === "game")} onClick={() => setExportSizing("game")}>
                      游戏（1格=1米）
                    </button>
                  </div>
                  {exportSizing === "print" ? (
                    <>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-[var(--dim)]">最长边</span>
                        {[50, 100, 150, 200].map((mm) => (
                          <button key={mm} type="button" aria-label={`最长边 ${mm} 毫米`} aria-pressed={exportMm === mm} className={chipBtn(exportMm === mm)} onClick={() => setExportMm(mm)}>
                            {mm}mm
                          </button>
                        ))}
                        <input
                          type="number"
                          aria-label="最长边毫米数"
                          min={5}
                          max={1000}
                          value={exportMm}
                          onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setExportMm(v); }}
                          className="h-10 w-20 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 text-sm font-bold text-[var(--text)]"
                        />
                        <span className="text-xs font-semibold text-[var(--dim)]">mm</span>
                      </div>
                      <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
                        打出来约 {(() => {
                          const longest = Math.max(threeExportSize.x, threeExportSize.y, threeExportSize.z) || 1;
                          const k = Math.max(5, exportMm || 100) / longest;
                          return `${(threeExportSize.x * k).toFixed(0)} × ${(threeExportSize.y * k).toFixed(0)} × ${(threeExportSize.z * k).toFixed(0)} mm（宽×高×深）`;
                        })()}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
                      游戏里约 {threeExportSize.x.toFixed(1)} × {threeExportSize.y.toFixed(1)} × {threeExportSize.z.toFixed(1)} 米（宽×高×深），颜色都在
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {exportError && <p role="alert" className="mt-3 text-sm font-semibold text-[#e23b3b]">{exportError}</p>}
          <button type="button" disabled={exportBusy} onClick={() => void doExport("share")} className="mt-5 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50">
            {exportBusy ? "正在做文件…" : "分享文件"}
          </button>
          <button type="button" disabled={exportBusy} onClick={() => void doExport("download")} className="mt-2 h-12 w-full rounded-xl bg-[var(--bg)] text-base font-bold disabled:opacity-50">
            下载到手机
          </button>
        </Sheet>
      )}

      {sheet === "pixelTools" && (
        <Sheet title="像素工具箱" onClose={() => setSheet(null)}>
          {pixelToolsPanel}
        </Sheet>
      )}

      {sheet === "layers" && mode !== "three" && (
        <Sheet title={mode === "pixel" ? "像素2D图层" : "涂画图层"} onClose={() => setSheet(null)}>
          {layerPanel}
        </Sheet>
      )}

      {sheet === "text" && (
        <Sheet title="写字标注" onClose={() => setSheet(null)}>
          <input
            aria-label="标注文字"
            value={textValue}
            maxLength={60}
            autoFocus
            onChange={(e) => setTextValue(e.target.value)}
            placeholder="比如：这里要弯过去"
            className="h-12 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
          />
          <button
            type="button"
            className="mt-4 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)]"
            onClick={() => {
              if (textAt && textValue.trim()) {
                addSketchShape({
                  t: "text", color, size: width <= 4 ? 36 : width <= 8 ? 48 : width <= 14 ? 64 : 88, at: textAt, text: textValue.trim(),
                });
              }
              setSheet(null);
            }}
          >
            写到纸上
          </button>
        </Sheet>
      )}

      {resetDialog}
    </OneScreen>
  );
}


function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Sample frames out of the MP4 in the browser and encode a looping GIF. */
async function videoToGif(url: string): Promise<Blob> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("视频读不出来，做不了 GIF。"));
  });
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (!duration || !video.videoWidth) throw new Error("视频读不出来，做不了 GIF。");
  const frames = Math.min(30, Math.max(8, Math.round(duration * 4)));
  const w = 320;
  const h = Math.max(1, Math.round((320 * video.videoHeight) / video.videoWidth));
  const canvases: HTMLCanvasElement[] = [];
  for (let i = 0; i < frames; i++) {
    video.currentTime = Math.min(duration - 0.05, (duration * i) / frames + 0.01);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      video.onseeked = () => { clearTimeout(timer); resolve(); };
    });
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(video, 0, 0, w, h);
    canvases.push(canvas);
  }
  return gifBlob(canvases, Math.max(5, Math.round((duration * 100) / frames)));
}

/** Real WebM: replay the MP4 through a canvas and record it (silent). */
async function videoToWebm(url: string): Promise<Blob> {
  const mimeType = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
  if (!mimeType) throw new Error("这个浏览器转不了 WebM，请用 MP4 或 GIF。");
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("视频读不出来，转不了 WebM。"));
  });
  const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("视频读不出来，转不了 WebM。");
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => (chunks.length
      ? resolve(new Blob(chunks, { type: "video/webm" }))
      : reject(new Error("WebM 没转出来，请用 MP4 或 GIF。")));
    recorder.onerror = () => reject(new Error("WebM 没转出来，请用 MP4 或 GIF。"));
  });
  const draw = () => {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (!video.ended) requestAnimationFrame(draw);
  };
  video.onended = () => setTimeout(() => recorder.state !== "inactive" && recorder.stop(), 150);
  recorder.start(250);
  await video.play();
  draw();
  return done;
}

function VideoPlayer({ url, title, poster }: { url: string; title: string; poster?: string | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  // The list refetches every few seconds; keeping the first URL for this
  // video means a refreshed address can never reset the player mid-tap.
  const [src] = useState(url);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [opening, setOpening] = useState(false);
  const [playError, setPlayError] = useState("");
  const [loop, setLoop] = useState(true);
  // Never autoplays: the cover and the big play button show first, and it
  // only moves (with sound) when the play button is tapped. After that the
  // native controls stay uncovered, so nothing can block them.
  const [muted, setMuted] = useState(false);
  const play = async (withMuted = muted) => {
    const el = ref.current;
    if (!el) return;
    setPlayError("");
    setOpening(true);
    el.muted = withMuted;
    el.volume = 1;
    if (el.readyState === 0) el.load();
    try {
      await el.play();
      setStarted(true);
    } catch (e) {
      // Show the real reason and uncover the native controls to try there.
      setStarted(true);
      setPlayError(`没播起来：${e instanceof Error ? e.message : "浏览器没让它播放"}。可以点视频左下角的播放键再试，或先下载到本地看。`);
    } finally {
      setOpening(false);
    }
  };
  const togglePlay = () => (playing ? ref.current?.pause() : void play());
  const toggleSound = () => {
    const el = ref.current;
    if (!el) return;
    el.muted = !muted;
    el.volume = 1;
    setMuted(!muted);
    if (muted && el.paused) void play(false);
  };
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [format, setFormat] = useState<"mp4" | "gif" | "webm">("mp4");
  const [fileName, setFileName] = useState(title.replace(/[\\/:*?"<>|]/g, "") || "我的视频");
  const webmOk = typeof MediaRecorder !== "undefined"
    && ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].some((t) => MediaRecorder.isTypeSupported(t));
  const btn = "h-9 rounded-lg bg-[var(--bg)] px-3 text-xs font-bold text-[var(--text)] disabled:opacity-50";
  const save = async (how: "download" | "share") => {
    setBusy(how);
    setError("");
    setDone("");
    try {
      const blob = format === "mp4" ? await (await fetch(url)).blob()
        : format === "gif" ? await videoToGif(url)
        : await videoToWebm(url);
      const name = `${fileName.trim().replace(/[\\/:*?"<>|]/g, "") || "我的视频"}.${format}`;
      if (how === "share") {
        const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
        if (navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: name });
            setDone(`${name} 已经分享出去了`);
            return;
          } catch { return; }
        }
        downloadBlob(blob, name);
        setDone(`这里弹不出分享，已下载 ${name}，可以从手机文件里发到聊天`);
        return;
      }
      downloadBlob(blob, name);
      setDone(`已下载 ${name} 到手机本地`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "文件没做出来，请再试一次。");
    } finally {
      setBusy("");
    }
  };
  return (
    <div>
      <div className="relative">
        <video
          ref={ref}
          src={src}
          controls
          loop={loop}
          poster={poster ?? undefined}
          playsInline
          preload="auto"
          aria-label={title}
          onPlay={() => { setPlaying(true); setStarted(true); setPlayError(""); }}
          onPause={() => setPlaying(false)}
          onError={() => {
            const code = ref.current?.error?.code;
            setStarted(true);
            setPlayError(code === 4
              ? "这个视频的格式这个浏览器播不了，可以先下载 MP4 到本地看。"
              : "视频没拿下来，检查一下网络再点播放，或先下载到本地看。");
          }}
          className="w-full rounded-xl bg-black"
        />
        {!started && (
          <button
            type="button"
            aria-label="播放视频"
            onClick={togglePlay}
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/25"
          >
            <span className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)] shadow-lg">
              <svg viewBox="0 0 24 24" className="ml-1.5 h-10 w-10" fill="currentColor" aria-hidden="true">
                <path d="M7 4.5v15l13-7.5-13-7.5z" />
              </svg>
            </span>
            <span className="rounded-full bg-black/65 px-3 py-1 text-sm font-bold text-white">{opening ? "正在打开视频…" : "点这里播放"}</span>
          </button>
        )}
      </div>
      {playError && <p role="alert" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold leading-6 text-[#c62f2f] dark:text-[#ff8a8a]">{playError}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className="h-11 rounded-xl bg-[var(--accent)] px-5 text-base font-bold text-[var(--on-accent)]"
          onClick={togglePlay}
        >
          {playing ? "暂停" : opening ? "正在打开…" : "播放"}
        </button>
        <button
          type="button"
          aria-pressed={!muted}
          className={`h-11 rounded-xl px-4 text-base font-bold ${muted ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)] text-[var(--text)]"}`}
          onClick={toggleSound}
        >
          {muted ? "开声音" : "静音"}
        </button>
        <button type="button" aria-pressed={loop} className={btn} onClick={() => setLoop(!loop)}>
          循环{loop ? " · 开" : " · 关"}
        </button>
      </div>
      <div className="mt-3 rounded-xl bg-[var(--surface)] p-3 text-[var(--text)]">
        <h3 className="text-base font-bold">下载到本地（MP4 / GIF / WebM）</h3>
        <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label="视频格式">
          {([["mp4", "MP4"], ["gif", "GIF 小动画"], ...(webmOk ? [["webm", "WebM"]] as const : [])] as ["mp4" | "gif" | "webm", string][]).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-label={`格式 ${label}`}
              aria-pressed={format === v}
              className={`rounded-lg px-3 py-2 text-sm font-bold ${format === v ? "bg-[#1b2537] text-white dark:bg-[#eef2f8] dark:text-[#1b2537]" : "bg-[var(--bg)]"}`}
              onClick={() => setFormat(v)}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-[var(--dim)]">
          GIF 方便贴到聊天室做小动画；{webmOk ? "WebM 要按视频时长播一遍来转，没有声音；" : "这个浏览器转不了 WebM；"}
          MOV 和动态 WebP 在浏览器里真转不出来，没放假选项，用 MP4 或 GIF 代替。
        </p>
        <label className="mt-2 block text-xs font-bold text-[var(--dim)]" htmlFor="video-file-name">文件名</label>
        <input
          id="video-file-name"
          value={fileName}
          maxLength={80}
          onChange={(e) => setFileName(e.target.value)}
          className="mt-1 h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 text-base text-[var(--text)]"
        />
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void save("download")}
          className="mt-3 h-12 w-full rounded-xl bg-[var(--accent)] text-base font-bold text-[var(--on-accent)] disabled:opacity-50"
        >
          {busy === "download" ? (format === "webm" ? "正在转 WebM，要等视频播完…" : "正在做文件…") : `下载到本地（${format.toUpperCase()}）`}
        </button>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void save("share")}
          className="mt-2 h-11 w-full rounded-xl bg-[var(--bg)] text-base font-bold disabled:opacity-50"
        >
          {busy === "share" ? "正在做文件…" : "分享到聊天"}
        </button>
        {done && <p role="status" className="mt-2 text-sm font-semibold">{done}</p>}
        {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#e23b3b]">{error}</p>}
      </div>
    </div>
  );
}

/** Bottom sheet for a tool (图层, 导出, 工具箱); areas are tab panels. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-20 flex items-end bg-black/45" role="dialog" aria-label={title}>
      <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] px-4 pb-safe pt-4 text-[var(--text)] sm:mx-auto sm:mb-6 sm:max-w-lg sm:rounded-3xl">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h2>
          <button type="button" aria-label="关上" onClick={onClose} className="h-9 w-9 rounded-lg bg-[var(--bg)] text-lg font-bold">
            ×
          </button>
        </div>
        <div className="pb-4">{children}</div>
      </div>
    </div>
  );
}
