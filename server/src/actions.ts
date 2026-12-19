import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, isNotNull, isNull, like, lt, ne } from "drizzle-orm";
import * as schema from "./schema";
import { buildBlockWorldScene } from "./blockScene";
import {
buildPrimitiveMesh, compactShapeSchema, expandPixelArt, expandSketchShapes,
expandVoxels, pixelDocument, pixelPaletteSchema, pixelRowsSchema,
primitiveSchema, voxelFillSchema, voxelLayerSchema, voxelPaletteSchema,
voxelTupleSchema, type CompactVoxel,
} from "./compact";

// The editable document format, handed to Sunny alongside every drawing so the
// agent can render, understand, and write back the same shape of data.
const FORMAT =
  'document 是 JSON。涂画: {"kind":"sketch","width":900,"height":1500,"originX":0,"originY":0,"layers":[...],"currentLayer":"层id","shapes":[...],"background":null}。默认画布 900×1500；「四周扩充」每边 +225、最大 2700×3300，只增大 width/height 并把 originX/originY 向外移动，已有笔画、文字和底图坐标原样不动，所以扩出的新区域可以是负坐标。当前纸面范围是 x originX..originX+width、y originY..originY+height。' +
  'layers 从最下面一层到最上面一层（最多 12 层），每层 {"id":"...","name":"图层 1","visible":true,"opacity":0.1到1,"shapes":[...],"image":null 或 {"drawingId":123,"x":0,"y":0,"width":900,"height":1500}}；currentLayer 是当前选中层的 id，画笔、形状、文字、橡皮、抓取、清空都只作用这一层。' +
  'image 是 AI图/照片底图层引用的原图作品 id 和它原来放置的矩形 x/y/width/height：渲染时把原图等比放进这个矩形，再按顺序画该层 shapes；扩充画纸只在周围加纸，绝不拉伸或重新居中底图。eraser 只擦自己这一层（能擦掉看到的底图部分，但原图文件本身没改）；visible:false 的层不显示但数据还在。' +
  '每层 shapes 里 t 为 pen/eraser（pts 为 [{x,y}] 点列）、line/rect/ellipse/arrow（a、b 为两端点，rect/ellipse 可带 fill:true）、' +
  'curve（a 起点、c 控制点、b 终点，二次贝塞尔）、text（at 位置、text 文字、size 字号）、cut（pts 为闭合选区点列，只把这一层选区里的像素切掉，没有 color/w）；其他每项带 color（#rrggbb）和 w（线宽，text 除外），画板自己画的还带 seq（跨层落笔顺序，撤销靠它，原样保留）。' +
  '涂画「抓取」是 Photoshop 式当前层框选/套索：橙色虚线只是本机选区，不进 document；选好后另选抓成图层、移动、删除或换颜色。抓到的透明 PNG 是独立图片作品，插在原层正上方成 image 图层（矩形就是选区外框或移动后的外框）；移动/换颜色同时在原层末尾加 cut，删除只加 cut，原图文件和其他层不动，操作可撤销并跨设备同步。用户口述复杂抓取时 Sunny 必须先 getDeviceControl 再 getLatestDrawing fresh-read 当前涂画 document 和缩略图，按用户描述认准图层与坐标区域，分不清先问不要猜；图层有导入/照片 image 时用 getCurrentPhoto({id:image.drawingId,includeImage:true}) 取原图字节（AI 图用 getDrawing 的 imageUrl），在本地按图层矩形和 shapes 渲染/裁出透明 PNG，用 uploadPhoto（openInPhoto:false，imageBase64 可传 $file）存抓取图，再用 savePolishedDrawing 写回保留尺寸和全部图层的新版：抓成图层只插新层，移动/换颜色原层加 cut 并插新层，删除只加 cut；不要压平图层，不要把选区虚线画进 document。' +
  '涂画「导入」在「导出」旁边：PNG、JPG/JPEG/JFIF、WebP、GIF（第一帧）、BMP、SVG、AVIF、ICO 直接解码，HEIC/HEIF/TIFF 以这台设备浏览器能解为准，转 JPEG/PNG 存成图片作品并放最下面底图层、当前绘画层仍选中；PDF/PPTX 不能直接变成图层，须先导出或截图成 PNG/JPG。' +
  '顶层 shapes 只是所有可见层 shapes 从下到上拼起来的兼容副本、background 只是第一张底图的兼容副本，冲突时以 layers 为准，绝不要只改顶层 shapes。' +
  'Sunny 写回涂画必须保留 width/height/originX/originY、layers 的 id、顺序、名字、显隐、透明度、image（含矩形）和 currentLayer，除非用户明确要求扩充或移动；漏写尺寸时服务端会从原画补齐，绝不能把扩充过的画布缩回默认，以及没被要求改的层原样不动；只改用户指定的那一层（没指定就只改 currentLayer），新增/删除/调序/改透明度须是用户的意思，改完让顶层 shapes/background 与 layers 一致（服务端也会再同步一次）。' +
  '没有 layers 的旧涂画：background:{drawingId,opacity,visible} 是最下面的底图层，shapes 是它上面的图层 1，画板打开时就这样迁移、什么都不丢；curvePts 是还没点完的曲线点。' +
  '像素2D: {"kind":"pixel","size":32,"cells":[...],"frames":[...],"frameIndex":0,"layerIndex":0}。默认 32×32 格，另有 16×16、64×64 预设；「四周扩充」每边 +8 格、最大 192×192 格，所以 size 可以是 16..192 的整数，扩充时所有帧和图层原来的画逐格留在中间、新区域透明。' +
  'cells 是当前帧所有可见图层合成后的结果，长度 size*size、按行优先，每格为 "#rrggbb" 或 null（透明）；' +
  'frames 每帧有 layers（从下到上，每层 id、name、visible、cells），layerIndex 是当前层。改像素2D时保留当前 size、帧和图层结构与 id，除非用户明确要求扩充或换预设，只改用户指定的帧和层（没指定就只改当前帧当前层），并让顶层 cells 与当前帧合成结果一致；没有 frames 的旧像素2D只看 cells。整幅新像素画不要逐格写 cells，用 savePixelArtCompact 一次传 palette+rows（每行一串字符），服务端展开；整幅涂画用 saveSketchCompact（path 字符串等紧凑形状）、整个方块场景用 saveVoxelSceneCompact（fills 范围/layers 字符图）、参数化平滑模型用 saveModelCompact（primitives 零件），都不要逐点、逐方块、逐网格数字写 document。' +
  '所有操作（每一笔、清空当前层、撤销/重做、选层/显隐/增删调序/改名/透明度、像素帧、3D 增删改、模式、工具设置）都同步到服务端，空画布也存（涂画所有层都空且无底图才是真的空了）；document 永远是最新状态，imageUrl 缩略图紧随其后，冲突时以 document 为准。' +
  '像素3D/3D 是同一个场景的两个标签: {"kind":"three","space":{"width":32,"depth":32,"height":32},"voxels":[{"x":0,"y":0,"z":0,"color":"#rrggbb","block":"grass|dirt|stone|log|planks|leaves|sand|brick|glass|snow|gold|diamond（可省，省了是纯色）"}],' +
  '"objects":[{"id":"...","type":"box|sphere|cylinder","x":0,"y":0.5,"z":0,"scale":1,"color":"#rrggbb"}],"lines":[{"id":"...","color":"#rrggbb","height":1,"points":[{"x":0,"z":0}]}],' +
  '"view":"voxel|smooth|model","model":null 或 {"kind":"earphone|mesh","name":"...","mesh":{"positions":[...],"indices":[...],"colors":["#rrggbb"]},"x":0,"y":0,"z":0,"scale":1,"rotY":0,"tilt":false,"color":"#rrggbb"},"smooth":null 或同 mesh 形状,"syncViews":true,"syncPending":null,"voxelsFromModel":false}；' +
  'mesh 的 colors 要么整组省掉，要么和顶点一一对应（长度=positions 长度/3），拼零件时每个零件给满自己的颜色数，少几个会让后面零件颜色错位、服务端会拒收。' +
  'space 是同一场景共同的空间尺寸（width 长 × depth 宽 × height 高），默认 32×32×32 格；「扩地板」四周各 +8 格、「加高度」+16 格，最大 128×128×128 格，只改 space，voxels/model/objects/lines 坐标原样不动。方块 x -width/2..width/2-1、z -depth/2..depth/2-1、y 0..height-1 向上、1 格=1 个方块，体素最多 6000 个；Sunny 写回必须保留 space，除非用户明确要求扩充，漏写时服务端会从原场景补齐。「选取」工具把选取和操作分开：像素3D单选/多选方块（多选可点选增减或拖框圈一堆）、3D单选/多选物体，高亮只在本机；选好后另选换颜色、删除或移动，移动时按住一个已选中的拖动、整组保持形状落位，操作才写入 document 并可撤销、跨设备同步。view=voxel 是像素3D 方块，smooth 是方块平滑出的现实物品，model 是原平滑模型。' +
  '联动开关 syncViews（缺省/旧画=true，默认开，用户在底部工具栏切换，写回时必须原样保留，不要自己改）：syncViews=true 时两边同步，Sunny 改了 voxels 就要让 smooth 跟上（自己重算 smooth，或保留旧 smooth 并设 syncPending:"smooth"，画板切到 3D 时会按最新方块重算；不要留一份看着像最新、其实对不上的 smooth 且不标 pending），改了 model/smooth 形状就要把 voxels 一起更新成对应的方块（模型改动也可设 syncPending:"voxels"，但只在 voxelsFromModel=true 或 voxels 为空时画板才会按模型重新体素化）；objects/lines 联动时两边都显示。syncViews=false 时两边独立：只改用户说的那一边，另一边的 voxels/smooth/model 原样保留、不要重算不要清空，objects/lines 只算 3D 那边。syncPending 是 "smooth"|"voxels"|null，表示最后一次改动让哪边过期了（读到 syncPending:"smooth" 时以 voxels 为准、smooth 是旧的；"voxels" 时以 model 为准）；voxelsFromModel=true 表示方块是从 model 体素化来的，不是的话联动也绝不能拿 model 覆盖自己搭的方块。' +
  'model.kind=earphone 是内置的 HAVIT i39 耳机支架 v20 一体带版（未定稿，源文件 ~/workspace/your_files/havit-i39-holder/havit-i39-holder-v20-one-ribbon.stl，毫米 Z 向上，场景里 1 格=10mm、Y 向上、居中落地）；' +
  '用户在聊天里说改耳机支架形状时，Sunny 按以往的参数化模型改出新 STL，换算成场景坐标（Y 向上、1 格=10mm、居中、最低点 y=0）的 positions+indices，以 model.kind=mesh 写回（name 写清版本），或按用户意思只改 voxels；不要假装改了内置模型本身。' +
  '四个区都有「清空并恢复默认」：用户两步确认后，旧内容不是马上删掉：keepInTempBeforeReset 先把当前非空的那一幅/那一场景整幅原样放进素材管理临时文件夹（标题图层/帧/场景标签收藏撤销历史都跟着，保留期限从这一刻起算、默认 7 天后没移走才自动删除，移进其他文件夹按那个文件夹期限/自建默认永久、收藏豁免；存不上就不清空），保存成功才另开空白新作品一键清掉全部内容（涂画全部图层底图笔迹不用逐层清、像素2D全部帧和图层、像素3D/3D 同一场景的方块平滑版原模型物体线条一起，素材管理别的作品不动），尺寸按那台设备当时画布区的大小重新定——涂画是画布区实际像素（含屏幕像素密度、封顶 2700×3300，所以大屏上可以是横纸、origin 回到 0,0、只有一个图层 1），像素2D 按短边取 16..96 格一帧一层，3D 空间长宽高同数 32..64 格；空区第一次使用也这样初始化。新空白是普通内容修改：自动保存、跨设备同步，撤销也能退回清空前，但独立找回靠临时文件夹里那份旧作品，继续画新的不会盖掉它。Sunny 读到既不是出厂默认、也不是扩充出来的尺寸时不要当成错误、更不要缩回默认，写回原样保留。' +
  '临时文件夹就是垃圾桶：用户在任何区点删除整份内容（照片、录音/音频、实时帧，或在素材管理删涂画/像素/3D/AI图/视频等任何作品），都不是马上销毁，而是整份原样放进素材管理的系统临时文件夹、标上已删除（trashed_at），从自己那个区的列表里消失；临时文件夹默认 7 天，期限从点删除那一刻起算，7 天里没找回、没提到其他文件夹，每日清理才真正自动删除（期限在设置里改过就按实际天数，正在垫在涂画底图层里的原图先不自动删）。比如拍了一张觉得不合适删掉，后面拍的还不如第一张，就去素材管理临时文件夹把标着已删除的那张点开找回——点开、移到其他文件夹或收藏都算找回，移进自建文件夹默认永久。Sunny 在聊天里被请来删东西也走 deleteDrawing/deleteMany（进垃圾桶），找回用 restoreDrawings 或直接打开；只有用户明说彻底删掉才用 deleteForever（也只能删已经在垃圾桶里的）；素材管理顶部「临时文件夹 · 期限」按钮旁边有「清空临时文件夹中的内容」，全部清空和勾选后选择性永久删除都先 previewEmptyTempFolder（选择性传 ids）写清数量和大小、用户确认后才 emptyTempFolder 永久删除确认的临时内容，「管理临时文件夹中的内容」按钮里勾选后只一键按区放进相应目录或选择性永久删除、不选自建文件夹，进相应目录后再移到自建文件夹（已删除、没点删除的和其中收藏都算），正在打开/使用/处理中的和被保留作品或其撤销记录引用的原图留下，其他文件夹不动，Sunny 不能跳过预览确认自己清空。画布里面的橡皮、删选区/图层/方块是编辑，靠撤销找回，不进垃圾桶；实时帧滚动顶掉最旧的、视频新版覆盖旧版这类自动轮换也不是用户点删除，照旧。' +
  '素材管理有九个与内容标签区一一对应的系统默认文件夹（kind=default，永久保存、不自动删除，名字不改、不能删，可以建子文件夹）：涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区；area 分别是 sketch/pixel/three/pixel3d/image/photo/video/audio/liveframe。新建和删掉的内容仍先按原规矩进临时文件夹，不会自己乱搬已有作品；「管理临时文件夹中的内容」里勾选后点「一键放到相应的目录」，或 Sunny 被明确请来归位时用 moveDrawingsToDefaultFolders，就按每份内容现在的区分别转进对应默认文件夹（3D 场景按现在显示的是平滑 3D 还是像素3D），已删除的转出去就是找回；这个按钮里不选自建文件夹，放好后进相应目录里再 moveDrawings 移到自建文件夹。音频区下面还有一个「音色」子文件夹专门放音色包：音色包是一个文件（document kind=voicepack，素材管理里类型算音频、行上写音色包），在音频区选中一段本人/家人说话的声音、勾了声音本人同意，几秒就提取好直接进这个子文件夹永久保存（包里封着处理过的参考声、量出的音高特征和同意记录），原声删了也能用；念文字直接选一个音色包（getAudioState 的 voice_packs/selected_voice_pack_id，selectVoicePack 选取，requestVoicePackSpeech 念），不用每次从音频文件提取。音色包落在临时文件夹时，一键放到相应的目录会把它转回音频区的音色子文件夹。制作只要几秒，慢的是云机合成（第一次装工具可能好一会儿）；绝不拿通用语音变调冒充包里的音色，不得冒充别人。' +
  '导出在画板里做：STL/3MF 打印（最长边毫米可调）、GLB/OBJ 游戏（1 格=1 米）。' +
  'AI 图: {"kind":"image","ai":true,"prompt":"...","style":"...","size":"..."}，图片在 imageUrl；每条生成历史都是生成的内容和当时的提示词一起，点选历史不用弹窗：覆盖前当前提示词/风格/尺寸/图片先自动放进临时文件夹成一条 AI 历史（还没生成过的修改也在，本来原样在临时文件夹不重复存），再直接换成点选的，默认 7 天内能选回来。AI图和涂画是单向联动开关（board_state.ai_link，和照片联动默认都关着、涂画联动在照片区和 AI图之间二选一，打开一个另一个自动关闭并在界面说明，getAiState/心跳里是 ai_link，setAiLink 拨它）：因为有提示词，只从 AI图把内容导到涂画区，涂画永不反过来改 AI图/提示词/历史；AI区联动开关那里可选图层（board_state.ai_link_layer_id，null=默认底图、最底下，setAiLinkLayer；选已有图层只换选中的那个图层，其他图层包括底图都保留不动，描摹把所选层调半透明）。联动不需要确认、不弹窗：联动只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹（默认 7 天），不把整幅涂画扔进临时文件夹，原作品点撤销也能退回联动前。这样可以在底图之上再放 AI图。' +
  '视频: {"kind":"video","prompt":"动作提示词","status":"pending|done|failed"}，由当前画作生成，结果在「素材管理」里播放。' +
  '照片: {"kind":"photo","width":0,"height":0,"originalName":"...","originalFormat":"JPG","storedFormat":"JPEG","editLog":["旋转 90°"],"sunnyRequest":"...","sunnyStatus":"idle|pending|failed"}；' +
  '照片和涂画有一个看得见的联动开关（board_state.photo_link，只放在照片区、涂画区不放联动开关，和 AI 联动默认都关着、二选一，getPhotoState/心跳里是 photo_link，setPhotoLink 拨它）：关着时拍照、上传、打开别的照片、改照片都不会动涂画——以前底图层直接指着照片 id、照片原地改了涂画会跟着变（页面缓存着所以常常重开才看得见），现在改照片之前服务端先把垫着这张的涂画换成冻结副本。照片区联动开关那里可选图层（board_state.photo_link_layer_id，null=默认底图、最底下，setPhotoLinkLayer；选已有图层只换选中的那个图层，其他图层包括底图都保留不动，描摹把所选层调半透明）。开着时当前照片会导到所选图层（图层带 photoLink:true，写回涂画必须原样保留这个标记和那一层），新拍/上传/打开的、实时帧放进照片区的、Sunny 改好的新版也一样；联动不需要确认、不弹窗（后台改图也一样）：只换选中的那个图层，其他图层包括底图都保留不动。改已经在所选图层里的同一张，那一层跟着变（笔画不动，不会每笔存一份历史或每笔弹框）。照片区不重复放画线/文字工具：画线、形状、文字、橡皮在涂画区做，笔画留在涂画图层、不写回照片原图；照片区只留裁剪、旋转、翻转、马赛克、局部模糊和调色。新照片换掉选中图层原来的内容时，只把那一层旧内容单独放进素材管理临时文件夹（标题带图层名和「联动前」，照片冻结，期限从这一刻起算默认 7 天），不把整幅涂画扔进临时文件夹；其他图层包括底图都留在原作品里，原作品点撤销也能退回，提到其他文件夹或收藏长留。Sunny 不要绕过开关自己把照片塞进涂画：开关关着就只改用户说的那一边。' +
  '照片的当前样子以图片本身为准（手动编辑已烘焙进当前图并实时自动保存），Sunny 用 getCurrentPhoto(includeImage:true) 读当前图和编辑状态，改完用 saveSunnyPhoto 写回新版。照片区有照片时照片在内容最上面，它下面就是针对这张照片的提示词框（document.sunnyRequest，getCurrentPhoto 也单独带 prompt）：用户在框里打字会自动保存，Muse 在聊天里被请来放一句进去、或改用户写的那句时，用 setPhotoPrompt 写同一个框（只改文字、不开始改图），用户几秒内能在框里看到、也能接着改；要真正按这句改图，再读图改好用 saveSunnyPhoto 写回（或用户点「让 Muse 按这句改」）。';

type Row = typeof schema.drawings.$inferSelect;
type Mode = "sketch" | "pixel" | "three";

/** A missing thumbnail/file blob must never take the whole board down:
 *  the document is the work, the picture beside it is replaceable, so a
 *  key the blob store no longer has reads as no image, not a 500. */
async function blobUrl(ctx: Ctx, key: string): Promise<string | null> {
  try {
    return await ctx.blobs.getUrl(key);
  } catch {
    return null;
  }
}

function modeOf(document: string): string {
  try {
    const kind = (JSON.parse(document) as { kind?: unknown }).kind;
    return typeof kind === "string" ? kind : "sketch";
  } catch {
    return "sketch";
  }
}

const isIntIn = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** The scene's shared room. Old scenes have no space and are the default
 *  32×32×32; a present-but-invalid space is refused rather than guessed. */
function spaceOf(input: unknown): { width: number; depth: number; height: number } | null {
  if (input === undefined || input === null) return { width: 32, depth: 32, height: 32 };
  if (!input || typeof input !== "object") return null;
  const s = input as { width?: unknown; depth?: unknown; height?: unknown };
  if (!isIntIn(s.width, 32, 128) || s.width % 2 || !isIntIn(s.depth, 32, 128) || s.depth % 2 || !isIntIn(s.height, 32, 128)) return null;
  return { width: s.width, depth: s.depth, height: s.height };
}

function sizeOf(document: string): string {
  try {
    const doc = JSON.parse(document) as { kind?: string; size?: number; width?: number; height?: number; space?: unknown; voxels?: unknown[]; objects?: unknown[] };
    if (doc.kind === "pixel" && doc.size) return `${doc.size}×${doc.size} 像素`;
    if (doc.kind === "three") {
      const model = (doc as { model?: { name?: string } | null }).model;
      const space = spaceOf(doc.space) ?? { width: 32, depth: 32, height: 32 };
      return `空间 ${space.width}×${space.depth}×${space.height} 格 · ${Array.isArray(doc.voxels) ? doc.voxels.length : 0} 个方块${model?.name ? ` · ${model.name}` : ` · ${Array.isArray(doc.objects) ? doc.objects.length : 0} 个物体`}`;
    }
    if (doc.kind === "voicepack") return "音色包";
    if (doc.width && doc.height) return `${doc.width}×${doc.height}`;
    return "";
  } catch {
    return "";
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^,]+,/, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Anything put back on the board must really open there, so check it can. */
function checkEditableDocument(document: string, expectedKind: string) {
  let doc: { kind?: unknown; width?: unknown; height?: unknown; originX?: unknown; originY?: unknown; shapes?: unknown; layers?: unknown; currentLayer?: unknown; size?: unknown; cells?: unknown; frames?: unknown; space?: unknown; voxels?: unknown; objects?: unknown; lines?: unknown };
  try {
    doc = JSON.parse(document) as typeof doc;
  } catch {
    throw new Error("document 不是有效的 JSON");
  }
  if (doc.kind !== expectedKind) {
    throw new Error(`document 的 kind 必须是 ${expectedKind}，和原画同一种，画板才能直接显示`);
  }
  if (expectedKind === "sketch") {
    if (!Array.isArray(doc.shapes)) throw new Error("涂画 document 缺少 shapes 数组");
    // Omitted bounds are an old drawing (or a write-back the server fills
    // from its source); present bounds must be a room the board can open.
    if (
      (doc.width !== undefined && !isIntIn(doc.width, 300, 2700))
      || (doc.height !== undefined && !isIntIn(doc.height, 300, 3300))
      || (doc.originX !== undefined && !isIntIn(doc.originX, -2000, 2000))
      || (doc.originY !== undefined && !isIntIn(doc.originY, -2000, 2000))
    ) {
      throw new Error("涂画 width/height/originX/originY 须为整数：默认 900×1500、origin 0,0，扩充最大 2700×3300，原坐标不动");
    }
    if (doc.layers !== undefined) {
      if (!Array.isArray(doc.layers) || !doc.layers.length || doc.layers.length > 12) {
        throw new Error("涂画 layers 须为 1 到 12 层的数组（从最下面到最上面）");
      }
      const ids = doc.layers.map((l) => (l && typeof l === "object" ? (l as { id?: unknown }).id : null));
      if (
        doc.layers.some((l) => !l || typeof l !== "object" || !Array.isArray((l as { shapes?: unknown }).shapes))
        || ids.some((id) => typeof id !== "string" || !id)
        || new Set(ids).size !== ids.length
      ) {
        throw new Error("涂画每一层都要有唯一的 id 和 shapes 数组");
      }
      if (typeof doc.currentLayer !== "string" || !ids.includes(doc.currentLayer)) {
        throw new Error("涂画 currentLayer 须是 layers 里某一层的 id");
      }
      for (const layer of doc.layers) {
        const image = (layer as { image?: unknown }).image;
        if (!image || typeof image !== "object") continue;
        const r = image as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
        if (
          (r.x !== undefined && !isIntIn(r.x, -2000, 4000))
          || (r.y !== undefined && !isIntIn(r.y, -2000, 4000))
          || (r.width !== undefined && !isIntIn(r.width, 1, 2700))
          || (r.height !== undefined && !isIntIn(r.height, 1, 3300))
        ) throw new Error("涂画底图 image 的 x/y/width/height 须是它原来放置的整数矩形，扩充画纸不要拉伸或移动它");
      }
    }
  }
  if (expectedKind === "pixel") {
    const size = typeof doc.size === "number" ? doc.size : 0;
    if (!isIntIn(size, 16, 192) || !Array.isArray(doc.cells) || doc.cells.length !== size * size) {
      throw new Error("像素画 document 的 size 须为 16..192 的整数（默认 32，四周扩充后可以更大），cells 长度须为 size*size");
    }
    if (doc.frames !== undefined) {
      const badFrame = !Array.isArray(doc.frames) || doc.frames.some((f) => {
        const layers = f && typeof f === "object" ? (f as { layers?: unknown }).layers : null;
        return !Array.isArray(layers) || layers.some((l) => {
          const cells = l && typeof l === "object" ? (l as { cells?: unknown }).cells : null;
          return !Array.isArray(cells) || cells.length !== size * size;
        });
      });
      if (badFrame) throw new Error("像素画每一帧每一层的 cells 长度都须为 size*size；扩充时所有帧和图层一起向外加格");
    }
  }
  if (expectedKind === "three") {
    if (!Array.isArray(doc.voxels) || !Array.isArray(doc.objects) || !Array.isArray(doc.lines)) {
      throw new Error("3D document 需要 voxels、objects、lines 三个数组");
    }
    if (doc.voxels.length > 6000 || doc.objects.length > 40 || doc.lines.length > 40) {
      throw new Error("像素3D 最多 6000 个方块、40 个物体、40 条线，这样手机不卡");
    }
    const space = spaceOf(doc.space);
    if (!space) {
      throw new Error("3D space 须为 {width,depth,height}：默认 32×32×32，长宽为 32..128 的偶数、高 32..128，扩地板/加高度只改 space");
    }
    const occupied = new Set<string>();
    for (const raw of doc.voxels) {
      const v = raw && typeof raw === "object" ? raw as { x?: unknown; y?: unknown; z?: unknown } : {};
      if (!isIntIn(v.x, -space.width / 2, space.width / 2 - 1) || !isIntIn(v.y, 0, space.height - 1) || !isIntIn(v.z, -space.depth / 2, space.depth / 2 - 1)) {
        throw new Error(`3D 方块坐标超出当前空间 ${space.width}×${space.depth}×${space.height} 格；先扩地板或加高度，不要让画板把方块钳到边上`);
      }
      const key = `${v.x},${v.y},${v.z}`;
      if (occupied.has(key)) throw new Error(`3D 同一格 ${key} 有两个方块，一格只能放一块`);
      occupied.add(key);
    }
    const meshes = [
      (doc as { smooth?: { positions?: unknown; indices?: unknown; colors?: unknown } | null }).smooth,
      (doc as { model?: { mesh?: { positions?: unknown; indices?: unknown; colors?: unknown } } | null }).model?.mesh,
    ];
    if (meshes.some((m) => m && (!Array.isArray(m.positions) || !Array.isArray(m.indices) || m.positions.length > 180_000 || m.indices.length > 240_000))) {
      throw new Error("3D 模型太细了，简化到 8 万个三角面以内再放进来");
    }
    // One colour per vertex, exactly: a part given a few colours too few
    // shifts every later part's colours forward (the duck's beak ended up
    // wearing the eyes' black). Refuse it here so the writer fixes the
    // counts instead of the board guessing. The board itself always saves
    // a normalised, full-length list, so autosave is unaffected.
    for (const m of meshes) {
      if (m && Array.isArray(m.positions) && m.colors !== undefined) {
        const vertices = Math.floor(m.positions.length / 3);
        if (!Array.isArray(m.colors) || m.colors.length !== vertices) {
          throw new Error(`3D 模型 colors 须和顶点一一对应：${vertices} 个顶点就要 ${vertices} 个颜色（现在 ${Array.isArray(m.colors) ? m.colors.length : "不是数组"}），少几个会让后面零件的颜色整体错位；不要颜色就整组省掉`);
        }
      }
    }
  }
}

/** A cleared board is a real state: its old thumbnail must not survive it. */
function isEmptyDocument(document: string): boolean {
  try {
    const doc = JSON.parse(document) as {
      kind?: string; shapes?: unknown[]; background?: unknown; curvePts?: unknown[];
      layers?: { shapes?: unknown[]; image?: unknown }[];
      cells?: (string | null)[]; frames?: { layers: { cells: (string | null)[] }[] }[];
      voxels?: unknown[]; objects?: unknown[]; lines?: unknown[]; model?: unknown; smooth?: unknown;
    };
    if (doc.kind === "sketch") {
      if (doc.layers?.length) return doc.layers.every((l) => !l.shapes?.length && !l.image) && !doc.curvePts?.length;
      return !doc.shapes?.length && !doc.background && !doc.curvePts?.length;
    }
    if (doc.kind === "pixel") {
      return doc.frames?.length
        ? doc.frames.every((f) => f.layers.every((l) => l.cells.every((c) => !c)))
        : (doc.cells ?? []).every((c) => !c);
    }
    if (doc.kind === "three") return !doc.voxels?.length && !doc.objects?.length && !doc.lines?.length && !doc.model && !doc.smooth;
    return false;
  } catch {
    return false;
  }
}

async function drawingById(ctx: Ctx, id: number | null | undefined): Promise<Row | null> {
  if (id == null) return null;
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.drawings).where(eq(schema.drawings.id, id)).limit(1);
  return row ?? null;
}

/** 素材管理 type: one 3D scene counts as 像素3D or 3D by what it is showing. */
function assetTypeOf(document: string): string {
  try {
    const doc = JSON.parse(document) as { kind?: string; view?: string };
    if (doc.kind === "three") return doc.view === "smooth" || doc.view === "model" ? "three" : "pixel3d";
    // A 音色包 belongs to 音频区: same type filter, same default folder.
    if (doc.kind === "voicepack") return "audio";
    return typeof doc.kind === "string" ? doc.kind : "sketch";
  } catch {
    return "sketch";
  }
}

function cleanTags(tags: string[]): string[] {
  const out: string[] = [];
  tags.forEach((t) => {
    const tag = t.trim().slice(0, 16);
    if (tag && !out.includes(tag) && out.length < 12) out.push(tag);
  });
  return out;
}

function tagsOf(row: Row): string[] {
  try {
    const tags = JSON.parse(row.tags) as unknown;
    return Array.isArray(tags) ? cleanTags(tags.filter((t): t is string => typeof t === "string")) : [];
  } catch {
    return [];
  }
}

type FolderRow = typeof schema.folders.$inferSelect;

async function allFolders(ctx: Ctx): Promise<FolderRow[]> {
  return ctx.db<typeof schema>().select().from(schema.folders).orderBy(schema.folders.createdAt, schema.folders.id);
}

/** The system 临时文件夹: always there, always visible, 7 days by default.
 *  Every folder the user makes starts permanent. */
async function ensureTempFolder(ctx: Ctx): Promise<FolderRow> {
  const db = ctx.db<typeof schema>();
  const [existing] = await db.select().from(schema.folders).where(eq(schema.folders.kind, "temp")).limit(1);
  if (existing) return existing;
  const now = new Date();
  const [inserted] = await db
    .insert(schema.folders)
    .values({ name: "临时文件夹", parentId: null, kind: "temp", retentionDays: 7, createdAt: now, updatedAt: now })
    .returning();
  if (!inserted) throw new Error("临时文件夹没建上");
  return inserted;
}

/** One system default folder per content tab, in tab order. `area` is the
 *  素材管理 asset type, so a 3D scene belongs to 3D or 像素3D by what it is
 *  showing when the user files it. New and deleted work still starts in
 *  the 临时文件夹; these are the permanent homes it can be filed into. */
const DEFAULT_FOLDERS = [
  { area: "sketch", name: "涂画" },
  { area: "pixel", name: "像素2D" },
  { area: "three", name: "3D" },
  { area: "pixel3d", name: "像素3D" },
  { area: "image", name: "AI图" },
  { area: "photo", name: "照片区" },
  { area: "video", name: "视频区" },
  { area: "audio", name: "音频区" },
  { area: "liveframe", name: "实时视频区" },
] as const;

async function ensureDefaultFolders(ctx: Ctx): Promise<FolderRow[]> {
  const db = ctx.db<typeof schema>();
  const existing = await allFolders(ctx);
  for (const wanted of DEFAULT_FOLDERS) {
    const row = existing.find((f) => f.area === wanted.area);
    if (row) {
      if (row.kind !== "default" || row.name !== wanted.name || row.parentId !== null || row.retentionDays !== 0) {
        await db.update(schema.folders)
          .set({ kind: "default", name: wanted.name, parentId: null, retentionDays: 0, updatedAt: new Date() })
          .where(eq(schema.folders.id, row.id));
      }
      continue;
    }
    const now = new Date();
    try {
      await db.insert(schema.folders).values({
        name: wanted.name, parentId: null, kind: "default", area: wanted.area,
        retentionDays: 0, createdAt: now, updatedAt: now,
      });
    } catch {
      // Another screen may have created it first; the unique area index
      // kept exactly one, and the fresh read below finds it.
    }
  }
  const fresh = await allFolders(ctx);
  // 音频区下面一个「音色」子文件夹，专门放音色包: a pack is one file in
  // 素材管理 like any other work, made straight into this permanent
  // subfolder instead of the 临时文件夹, so voices never sit under a
  // 7-day clock among the recordings. Repaired here if it is missing.
  const audioFolder = fresh.find((f) => f.area === "audio");
  if (audioFolder && !fresh.some((f) => f.parentId === audioFolder.id && f.name === "音色")) {
    const now = new Date();
    await db.insert(schema.folders).values({
      name: "音色", parentId: audioFolder.id, kind: "project", area: null,
      retentionDays: 0, createdAt: now, updatedAt: now,
    }).catch(() => undefined);
  }
  return DEFAULT_FOLDERS.flatMap((wanted) => {
    const row = fresh.find((f) => f.area === wanted.area);
    return row ? [row] : [];
  });
}

/** The 音色 subfolder under the 音频区 default folder, where 音色包 files
 *  live. Falls back to the 音频区 folder itself rather than losing a pack. */
async function ensureVoicePackFolder(ctx: Ctx): Promise<FolderRow> {
  const defaults = await ensureDefaultFolders(ctx);
  const audioFolder = defaults.find((f) => f.area === "audio");
  if (!audioFolder) throw new Error("音频区文件夹没找到，请再试一次。");
  const folders = await allFolders(ctx);
  return folders.find((f) => f.parentId === audioFolder.id && f.name === "音色") ?? audioFolder;
}

async function folderById(ctx: Ctx, id: number | null | undefined): Promise<FolderRow | null> {
  if (id == null) return null;
  const [row] = await ctx.db<typeof schema>().select().from(schema.folders).where(eq(schema.folders.id, id)).limit(1);
  return row ?? null;
}

/** New work starts in the 临时文件夹; a new version of existing work stays
 *  in that work's folder with its tags, so a project never leaks into temp. */
async function placeForNewWork(ctx: Ctx, source?: Row | null): Promise<{ folderId: number | null; tags: string }> {
  if (source) return { folderId: source.folderId, tags: source.tags };
  return { folderId: (await ensureTempFolder(ctx)).id, tags: "[]" };
}

/** Keep a sketch write-back's compatibility copies honest from its layers. */
function syncSketchCompat(doc: Record<string, unknown>) {
  if (!Array.isArray(doc.layers) || !doc.layers.length) return;
  const layers = doc.layers as Record<string, unknown>[];
  doc.shapes = layers
    .filter((l) => l.visible !== false)
    .flatMap((l) => (Array.isArray(l.shapes) ? l.shapes : []));
  const imageLayer = layers.find((l) => l.image && typeof l.image === "object");
  const image = imageLayer?.image as { drawingId?: unknown } | undefined;
  doc.background = typeof image?.drawingId === "number"
    ? {
        drawingId: image.drawingId,
        opacity: typeof imageLayer?.opacity === "number" ? imageLayer.opacity : 1,
        visible: imageLayer?.visible !== false,
      }
    : null;
}

async function boardRow(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.boardState).where(eq(schema.boardState.id, 1)).limit(1);
  return row ?? null;
}

/** board_state.settings is shared by several areas (tools, camera, the
 *  audio generation schemes…), so a save merges its own keys over what is
 *  stored instead of replacing the whole JSON and dropping the rest. */
function mergedSettings(existing: string, patch: Record<string, unknown>): string {
  let cur: Record<string, unknown> = {};
  try { const v = JSON.parse(existing || "{}") as unknown; if (v && typeof v === "object" && !Array.isArray(v)) cur = v as Record<string, unknown>; } catch { /* start clean */ }
  return JSON.stringify({ ...cur, ...patch });
}

async function ensureBoard(ctx: Ctx, activeMode: Mode = "sketch") {
  const existing = await boardRow(ctx);
  if (existing) return existing;
  const db = ctx.db<typeof schema>();
  const now = new Date();
  await db.insert(schema.boardState).values({ id: 1, activeMode, updatedAt: now });
  const created = await boardRow(ctx);
  if (!created) throw new Error("画板状态没存上");
  return created;
}

async function patchBoard(
  ctx: Ctx,
  patch: Partial<{
    activeMode: Mode;
    sketchId: number | null;
    pixelId: number | null;
    threeId: number | null;
    pendingSourceId: number | null;
    pendingSince: Date | null;
    aiPrompt: string;
    aiStyle: string;
    aiSize: string;
    aiImageId: number | null;
    settings: string;
    videoPrompt: string;
    videoSourceKind: string;
    videoSourceId: number | null;
    retentionDays: number;
    photoId: number | null;
    photoLink: boolean;
    aiLink: boolean;
    pendingPhotoLink: string | null;
    photoLinkLayerId: string | null;
    aiLinkLayerId: string | null;
    audioId: number | null;
    controlDeviceId: string | null;
    voiceDeviceId: string | null;
    voiceDeviceAt: Date | null;
  }>,
  activeModeIfNew: Mode = "sketch",
) {
  await ensureBoard(ctx, activeModeIfNew);
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.boardState)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(schema.boardState.id, 1));
}

async function rememberOpen(ctx: Ctx, mode: Mode, id: number, makeActive: boolean) {
  await patchBoard(
    ctx,
    {
      ...(mode === "sketch" ? { sketchId: id } : mode === "pixel" ? { pixelId: id } : { threeId: id }),
      ...(makeActive ? { activeMode: mode } : {}),
    },
    mode,
  );
}

async function fullDrawing(ctx: Ctx, row: Row) {
  return {
    id: row.id,
    title: row.title,
    mode: modeOf(row.document),
    asset_type: assetTypeOf(row.document),
    size: sizeOf(row.document),
    origin: row.origin,
    source_id: row.sourceId,
    is_draft: row.isDraft,
    favorite: row.favorite,
    folder_id: row.folderId,
    tags: tagsOf(row),
    trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
    note: row.note,
    document: row.document,
    format: FORMAT,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    sent_at: row.sentAt ? row.sentAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

const fullDrawingSchema = z.object({
  id: z.number(),
  title: z.string(),
  mode: z.string(),
  asset_type: z.string(),
  size: z.string(),
  origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(),
  is_draft: z.boolean(),
  favorite: z.boolean(),
  folder_id: z.number().nullable(),
  tags: z.array(z.string()),
  trashed_at: z.string().nullable(),
  note: z.string().nullable(),
  document: z.string(),
  format: z.string(),
  imageUrl: z.string().nullable(),
  sent_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

// ---- 撤销/重做历史 (server-kept, survives reload and reopen) ----
// The stacks used to live only in page memory: strokes autosaved to the
// server, but the moment the board page reloaded (switching to a voice
// chat and back is enough) the history was empty and 撤销 went grey with
// the lines still on the paper. New strokes worked again until the next
// reload — exactly the "有时可以有时不行" the user reported.
const undoHistorySchema = z.object({ past: z.array(z.string()), future: z.array(z.string()) });
type UndoHistory = { past: string[]; future: string[] };
/** Document zones: newest 40 steps each way, oldest dropped past ~1.5M
 *  chars total so a huge imported mesh cannot bloat every save. */
function trimHistory(past: string[], future: string[], maxSteps = 40, maxChars = 1_500_000): UndoHistory {
  const p = past.slice(-maxSteps);
  const f = future.slice(0, maxSteps);
  const total = () => p.reduce((a, s) => a + s.length, 0) + f.reduce((a, s) => a + s.length, 0);
  while (total() > maxChars && p.length > 1) p.shift();
  while (total() > maxChars && f.length > 0) f.pop();
  return { past: p, future: f };
}
async function undoHistoryOf(ctx: Ctx, id: number | null | undefined): Promise<UndoHistory> {
  if (id == null) return { past: [], future: [] };
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id)).limit(1);
  const list = (s: string | undefined) => {
    try {
      const v = JSON.parse(s ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  };
  return { past: list(row?.past), future: list(row?.future) };
}
async function storeUndoHistory(ctx: Ctx, id: number, h: UndoHistory) {
  const db = ctx.db<typeof schema>();
  const values = { drawingId: id, past: JSON.stringify(h.past), future: JSON.stringify(h.future), updatedAt: new Date() };
  await db.delete(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id));
  if (h.past.length || h.future.length) await db.insert(schema.undoHistories).values(values);
}

async function storePng(ctx: Ctx, id: number, pngBase64: string): Promise<string | null> {
  if (!pngBase64) return null;
  const key = `drawings/${id}.png`;
  await ctx.blobs.put(key, base64ToBytes(pngBase64), { contentType: "image/png" });
  return key;
}

const AI_STYLES: Record<string, string> = {
  pixel: "像素画风格，清晰的方块像素、有限配色、主体完整、干净背景，边缘不要模糊",
  product: "产品设计草图，线条清楚，结构和比例明确，浅色干净背景",
  three: "轻量 3D 效果图，低多边形，立体感清楚，干净背景",
  illustration: "插画风格，画面完整，配色好看",
};
const aiStyleSchema = z.enum(["pixel", "product", "three", "illustration"]);
const aiSizeSchema = z.enum(["square", "portrait", "landscape"]);
const aiImageSchema = z.object({
  id: z.number(),
  title: z.string(),
  prompt: z.string(),
  style: z.string(),
  size: z.string(),
  imageUrl: z.string().nullable(),
  // A current prompt+picture filed automatically before something
  // replaced it; it may be prompt-only when nothing had been generated.
  saved_current: z.boolean(),
  created_at: z.string(),
});
const aiCurrentSchema = z.object({
  prompt: z.string().max(1000), style: aiStyleSchema, size: aiSizeSchema,
});

function aiMeta(row: Pick<Row, "document">): { prompt: string; style: string; size: string; saved_current: boolean } | null {
  try {
    const doc = JSON.parse(row.document) as { kind?: string; ai?: boolean; prompt?: string; style?: string; size?: string; savedCurrent?: boolean };
    if (doc.kind !== "image" || !doc.ai) return null;
    return { prompt: doc.prompt ?? "", style: doc.style ?? "illustration", size: doc.size ?? "square", saved_current: doc.savedCurrent === true };
  } catch {
    return null;
  }
}

async function aiImage(ctx: Ctx, row: Row) {
  const meta = aiMeta(row);
  if (!meta) return null;
  return {
    id: row.id,
    title: row.title,
    ...meta,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    created_at: row.createdAt.toISOString(),
  };
}

async function aiState(ctx: Ctx) {
  const state = await ensureBoard(ctx);
  const db = ctx.db<typeof schema>();
  // AI-filtered and uncapped, not "newest works of every kind": every
  // generation is its own row, and a busy board must not push older
  // pictures out of the thumbnail history below the prompt.
  const rows = await db.select().from(schema.drawings)
    .where(and(
      like(schema.drawings.document, '%"kind":"image"%'),
      like(schema.drawings.document, '%"ai":true%'),
      isNull(schema.drawings.trashedAt),
    ))
    .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id));
  const history = [];
  for (const row of rows) {
    const image = await aiImage(ctx, row);
    if (image) history.push(image);
  }
  return {
    prompt: state.aiPrompt,
    style: state.aiStyle,
    size: state.aiSize,
    current: history.find((h) => h.id === state.aiImageId) ?? null,
    history,
    ai_link: state.aiLink,
    ai_link_layer_id: state.aiLinkLayerId,
  };
}

/** No overwrite popup: before a history pick, a new generation or a
 *  clear replaces the AI area's current content, that exact prompt +
 *  style/size + picture is filed in the 临时文件夹 as its own AI history
 *  record. An edited, never-generated prompt therefore survives with
 *  the picture it was sitting over (or on its own), and picking it back
 *  restores both. Content already exactly in the temp folder needs no
 *  duplicate. The picture blob is shared by reference; deleteRow only
 *  removes a blob when no other row still points at it. */
async function keepCurrentAiInTemp(
  ctx: Ctx,
  current?: { prompt: string; style: string; size: string },
  target?: Row | null,
  promptOnly = true,
): Promise<{ id: number | null; retention_days: number; message: string }> {
  const temp = await ensureTempFolder(ctx);
  const board = await ensureBoard(ctx);
  const prompt = current?.prompt ?? board.aiPrompt;
  const style = current?.style ?? board.aiStyle;
  const size = current?.size ?? board.aiSize;
  const found = await drawingById(ctx, board.aiImageId);
  const row = found && !found.trashedAt && aiMeta(found) ? found : null;
  const none = { id: null, retention_days: temp.retentionDays, message: "" };
  if (!row && (!prompt.trim() || !promptOnly)) return none;
  const sameWords = (meta: { prompt: string; style: string; size: string } | null) =>
    !!meta && meta.prompt.trim() === prompt.trim() && meta.style === style && meta.size === size;
  const targetMeta = target ? aiMeta(target) : null;
  // The pick changes nothing, or only adds its picture to the same words.
  if (target && sameWords(targetMeta) && (!row || row.id === target.id)) return none;
  const keptFor = temp.retentionDays > 0
    ? `${temp.retentionDays} 天内能从 AI 历史或素材管理临时文件夹选回来，想长留就提到其他文件夹或收藏`
    : "临时文件夹现在不自动删除，随时能从 AI 历史或素材管理选回来";
  if (row && sameWords(aiMeta(row)) && row.folderId === temp.id) {
    return { id: row.id, retention_days: temp.retentionDays, message: `覆盖前的当前内容本来就在临时文件夹，不会丢，${keptFor}` };
  }
  const now = new Date();
  const [inserted] = await ctx.db<typeof schema>().insert(schema.drawings).values({
    title: prompt.trim()
      ? `${prompt.trim().slice(0, 28)} · 覆盖前`
      : `${(row?.title ?? "AI图").slice(0, 71)} · 覆盖前`,
    document: JSON.stringify({ kind: "image", ai: true, prompt, style, size, savedCurrent: true }),
    imageBlobKey: row?.imageBlobKey ?? null,
    origin: "user",
    sourceId: row?.id ?? null,
    folderId: temp.id,
    tags: "[]",
    note: row
      ? "AI 区当前内容被新的选择或生成换掉之前自动留下的：当时的提示词、风格、尺寸和图片都在这里，点 AI 历史里这一条就能选回来。"
      : "AI 区当前提示词被新的选择换掉之前自动留下的：当时还没生成图片，提示词、风格和尺寸都在这里，点 AI 历史里这一条就能选回来。",
    createdAt: now,
    updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("当前内容没能先放进临时文件夹，所以这次没有覆盖，请再试一次。");
  return {
    id: inserted.id, retention_days: temp.retentionDays,
    message: row
      ? `覆盖前的当前提示词和图片已自动放进临时文件夹，不会丢，${keptFor}`
      : `覆盖前的当前提示词已自动放进临时文件夹，不会丢，${keptFor}`,
  };
}

/** How many pictures this exact prompt/style/size has already produced.
 *  A repeat is a fresh draw, never an overwrite: the count only lets the
 *  generation request ask for a visibly different interpretation. */
async function aiGenerationCount(ctx: Ctx, prompt: string, style: string, size: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select({ document: schema.drawings.document }).from(schema.drawings)
    .where(and(
      like(schema.drawings.document, '%"kind":"image"%'),
      like(schema.drawings.document, '%"ai":true%'),
    ));
  return rows.filter((row) => {
    const meta = aiMeta(row);
    return !!meta && !meta.saved_current && meta.prompt === prompt && meta.style === style && meta.size === size;
  }).length;
}

type VideoDoc = {
  kind: "video";
  prompt: string;
  status: "pending" | "done" | "failed";
  error?: string;
  videoBlobKey?: string;
  sourceTitle?: string;
  imageBase64?: string;
  mimeType?: string;
};

function videoDoc(row: Row): VideoDoc | null {
  try {
    const doc = JSON.parse(row.document) as VideoDoc;
    return doc.kind === "video" ? doc : null;
  } catch {
    return null;
  }
}

const videoInfoSchema = z.object({
  status: z.string(),
  prompt: z.string(),
  error: z.string().nullable(),
  url: z.string().nullable(),
});

async function videoInfo(ctx: Ctx, row: Row) {
  const doc = videoDoc(row);
  if (!doc) return null;
  return {
    status: doc.status,
    prompt: doc.prompt,
    error: doc.error ?? null,
    url: doc.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
  };
}

async function createVideoJob(
  ctx: Ctx,
  args: { sourceId: number | null; sourceTitle: string; prompt: string; imageBase64: string; mimeType: string },
) {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const doc: VideoDoc = { kind: "video", prompt: args.prompt, status: "pending", sourceTitle: args.sourceTitle };
  const [inserted] = await db
    .insert(schema.drawings)
    .values({
      title: `${args.prompt.slice(0, 24)} · 视频`,
      document: JSON.stringify(doc),
      origin: "sunny",
      sourceId: args.sourceId,
      ...(await placeForNewWork(ctx, await drawingById(ctx, args.sourceId))),
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("视频任务没存上，请再试一次。");
  await db.insert(schema.videoSourceImages).values({
    videoId: inserted.id, imageBase64: args.imageBase64, mimeType: args.mimeType,
  });
  const sourceKey = `videos/${inserted.id}-source.${args.mimeType === "image/png" ? "png" : "jpg"}`;
  await ctx.blobs.put(sourceKey, base64ToBytes(args.imageBase64), { contentType: args.mimeType });
  await db.update(schema.drawings).set({ imageBlobKey: sourceKey }).where(eq(schema.drawings.id, inserted.id));
  // One video per source drawing: drop superseded jobs now, but keep the
  // newest finished video watchable until this one actually succeeds.
  await pruneSourceVideos(ctx, inserted.id, args.sourceId, args.sourceTitle, true);
  const task = await ctx.agent.spawnTask(
    `小卓画板（slug: tu-hua-ban）的视频生成任务，视频 id=${inserted.id}。` +
      `先调用该空间的 getVideoJob 动作（参数 {"id": ${inserted.id}}），取出用户画作图片 imageBase64、mimeType 和动作提示词 prompt。` +
      "把 imageBase64 解码存成本地图片文件，然后用视频生成工具只生成 1 个视频：以这张画为画面，把用户动作提示词原文作为请求，" +
      "让画里的人物或主体按提示词动起来，保持原画的风格和主体样子；视频尽量短（约 5 秒）、适中分辨率就行，省空间。不要生成第二个视频。" +
      `成功后调用 saveVideoResult，参数 id=${inserted.id}，mp4Base64 传 {"$file": "<生成的视频文件路径>"}。` +
      "如果生成失败，也调用 saveVideoResult，传 id 和一句中文 error 说明原因。",
    { expectsAction: "saveVideoResult", dedupeKey: `video-${inserted.id}` },
  );
  if (!task.ok) {
    const failed: VideoDoc = { kind: "video", prompt: args.prompt, status: "failed", sourceTitle: args.sourceTitle, error: "视频任务没发出去，请再试一次。" };
    await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() }).where(eq(schema.drawings.id, inserted.id));
    ctx.invalidateQueries();
    return { id: inserted.id, status: "failed" };
  }
  ctx.invalidateQueries();
  return { id: inserted.id, status: "pending" };
}

/** The board must not keep pointing at a work that left its area. */
async function clearBoardPointers(ctx: Ctx, id: number) {
  const state = await boardRow(ctx);
  if (!state) return;
  await patchBoard(ctx, {
    ...(state.sketchId === id ? { sketchId: null } : {}),
    ...(state.pixelId === id ? { pixelId: null } : {}),
    ...(state.threeId === id ? { threeId: null } : {}),
    ...(state.aiImageId === id ? { aiImageId: null } : {}),
    ...(state.photoId === id ? { photoId: null } : {}),
    ...(state.audioId === id ? { audioId: null } : {}),
    ...(state.videoSourceId === id ? { videoSourceId: null } : {}),
    ...(state.pendingSourceId === id ? { pendingSourceId: null, pendingSince: null } : {}),
  });
}

/**
 * 临时文件夹就是垃圾桶. Deleting a whole work — a photo, a recording, a
 * live frame, or any work in 素材管理 — destroys nothing: the row moves
 * into the system 临时文件夹 marked 已删除, leaves its own area's lists
 * and the board's pointers, and keeps its document, files, tags,
 * favourite mark and undo history exactly as they were. A shot deleted
 * as not good enough can be fetched back when the next ones turn out
 * worse: opening it, moving it to another folder, or favouriting it
 * restores it. Left in the bin, the folder's retention (7 days by
 * default, counted from the deletion) removes it for good in the daily
 * cleanup. Only that cleanup, an explicit 彻底删除 of something already
 * in the bin, and the automatic rotations that were never a user
 * deletion (live frames rolling past 100, a video's newer version
 * replacing the old) call deleteRow.
 */
async function trashRow(ctx: Ctx, row: Row): Promise<boolean> {
  if (row.trashedAt) return false;
  const temp = await ensureTempFolder(ctx);
  const now = new Date();
  await ctx.db<typeof schema>().update(schema.drawings)
    .set({ folderId: temp.id, trashedAt: now, updatedAt: now })
    .where(eq(schema.drawings.id, row.id));
  await clearBoardPointers(ctx, row.id);
  return true;
}

/** Fetch a work back out of the bin. It stays in the 临时文件夹 as
 *  ordinary temp work, its retention counted from now, unless the
 *  caller is moving it somewhere permanent. */
async function restoreRow(ctx: Ctx, row: Row): Promise<Row> {
  if (!row.trashedAt) return row;
  const now = new Date();
  await ctx.db<typeof schema>().update(schema.drawings)
    .set({ trashedAt: null, updatedAt: now })
    .where(eq(schema.drawings.id, row.id));
  return { ...row, trashedAt: null, updatedAt: now };
}

/** When the daily cleanup removes this work for good, if ever. Retention
 *  belongs to the folder it sits in (unfiled and permanent folders never
 *  expire) and a 底图 original still in use is protected. Ordinary work
 *  counts from its last change and favourites are exempt; work in the
 *  bin counts from the deletion itself — the user said delete, so even
 *  a favourite goes when the days are up unless it is fetched back. */
function expiryOf(row: Row, folderMap: Map<number, FolderRow>, protectedIds: Set<number>): Date | null {
  const days = row.folderId == null ? 0 : folderMap.get(row.folderId)?.retentionDays ?? 0;
  if (days <= 0 || protectedIds.has(row.id)) return null;
  if (row.trashedAt) return new Date(row.trashedAt.getTime() + days * 86_400_000);
  return row.favorite ? null : new Date(row.updatedAt.getTime() + days * 86_400_000);
}

async function deleteRow(ctx: Ctx, id: number) {
  const db = ctx.db<typeof schema>();
  const row = await drawingById(ctx, id);
  if (row?.imageBlobKey) {
    // A 覆盖前 AI record shares its picture blob with the generation it
    // was sitting over; the bytes go only with the last row using them.
    const [other] = await db.select({ id: schema.drawings.id }).from(schema.drawings)
      .where(and(eq(schema.drawings.imageBlobKey, row.imageBlobKey), ne(schema.drawings.id, id))).limit(1);
    if (!other) await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
  }
  // A copied work may still share a video/audio blob with its original
  // (only when the bytes could not be read back to copy them), so those
  // bytes also go only with the last row naming them in its document.
  const blobStillUsed = async (key: string) => {
    const [other] = await db.select({ id: schema.drawings.id }).from(schema.drawings)
      .where(and(like(schema.drawings.document, `%${key}%`), ne(schema.drawings.id, id))).limit(1);
    return Boolean(other);
  };
  const videoKey = row ? videoDoc(row)?.videoBlobKey : undefined;
  if (videoKey && !(await blobStillUsed(videoKey))) await ctx.blobs.delete(videoKey).catch(() => undefined);
  await db.delete(schema.videoSourceImages).where(eq(schema.videoSourceImages.videoId, id));
  await db.delete(schema.undoHistories).where(eq(schema.undoHistories.drawingId, id));
  await db.delete(schema.photoImages).where(eq(schema.photoImages.photoId, id));
  await db.delete(schema.audioFiles).where(eq(schema.audioFiles.audioId, id));
  const audioKey = row ? audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey : undefined;
  if (audioKey && !(await blobStillUsed(audioKey))) await ctx.blobs.delete(audioKey).catch(() => undefined);
  await db.delete(schema.drawings).where(eq(schema.drawings.id, id));
  await clearBoardPointers(ctx, id);
}

/**
 * A regenerated video overwrites the old one instead of piling up on the
 * server: each source drawing keeps only its newest video. Favourites are
 * never auto-deleted. While a new job is still generating, the newest
 * finished video stays watchable; it goes only once the new one succeeds.
 * (v1.7 undo review: 视频 is a generation area, not an editor — the user
 * confirmed such areas need no undo stack, so this stays as designed:
 * favourite a video to keep it, other sources' videos stay in 素材管理.)
 */
async function pruneSourceVideos(
  ctx: Ctx,
  keepId: number,
  sourceId: number | null,
  sourceTitle: string | undefined,
  keepNewestDone: boolean,
) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings)
    .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id));
  const same = rows.flatMap((row) => {
    const doc = videoDoc(row);
    if (!doc || row.id === keepId || row.favorite || row.trashedAt) return [];
    const sameSource = sourceId !== null
      ? row.sourceId === sourceId
      : row.sourceId === null && (doc.sourceTitle ?? "") === (sourceTitle ?? "");
    return sameSource ? [{ row, doc }] : [];
  });
  const watchableId = keepNewestDone
    ? same.find((v) => v.doc.status === "done" && v.doc.videoBlobKey)?.row.id
    : undefined;
  for (const v of same) {
    if (v.row.id !== watchableId) await deleteRow(ctx, v.row.id);
  }
}

/** Drawings the board is using right now, including every 底图 layer original.
 *  Retention passes includeMedia=false: a photo or recording left open in
 *  its zone still expires in the 临时文件夹 (only moving it to a project
 *  folder or favouriting keeps it), but a 底图 original stays protected —
 *  under any sketch, not just the open one, so a 联动前 version filed in
 *  the 临时文件夹 (or one the user then moved to a project folder) can
 *  never be selected back with a hole where its picture was. */
async function openIds(ctx: Ctx, includeMedia = true): Promise<Set<number>> {
  const state = await boardRow(ctx);
  const ids = new Set<number>();
  if (!state) return ids;
  [state.sketchId, state.pixelId, state.threeId, state.aiImageId,
    ...(includeMedia ? [state.photoId, state.audioId] : [])].forEach((id) => {
    if (id != null) ids.add(id);
  });
  const sketches = includeMedia
    ? [await drawingById(ctx, state.sketchId)].filter((r): r is Row => r != null)
    : await ctx.db<typeof schema>().select().from(schema.drawings)
      .where(like(schema.drawings.document, '%"drawingId"%'));
  for (const sketch of sketches) {
    try {
      const doc = JSON.parse(sketch.document) as {
        kind?: string;
        background?: { drawingId?: number };
        layers?: { image?: { drawingId?: number } | null }[];
      };
      if (doc.kind !== "sketch") continue;
      if (doc.background?.drawingId) ids.add(doc.background.drawingId);
      doc.layers?.forEach((l) => { if (l.image?.drawingId) ids.add(l.image.drawingId); });
    } catch { /* no picture layers */ }
  }
  return ids;
}


// ---- 照片区 ----
type PhotoDoc = {
  kind: "photo";
  width: number; height: number;
  originalName?: string; originalFormat?: string; storedFormat?: string;
  editLog?: string[];
  // 照片下面提示词框的那句（用户和 Muse 同一份）+ 最后写入的时刻，
  // 客户端靠时刻认新旧，慢一步的旧轮询顶不掉刚写好的字。
  sunnyRequest?: string; sunnyRequestAt?: number; sunnyStatus?: string; sunnyError?: string;
};
function photoDoc(row: Row): PhotoDoc | null {
  try {
    const doc = JSON.parse(row.document) as PhotoDoc;
    return doc.kind === "photo" ? doc : null;
  } catch { return null; }
}
function checkPhotoDocument(document: string): PhotoDoc {
  let doc: PhotoDoc;
  try { doc = JSON.parse(document) as PhotoDoc; } catch { throw new Error("照片编辑状态不是有效的 JSON"); }
  if (doc.kind !== "photo") throw new Error("照片 document 的 kind 必须是 photo");
  return doc;
}
const photoMimeSchema = z.enum(["image/jpeg", "image/png", "image/webp"]);
async function storePhotoImage(ctx: Ctx, id: number, imageBase64: string, mimeType: string) {
  const key = `photos/${id}-current`;
  await ctx.blobs.put(key, base64ToBytes(imageBase64), { contentType: mimeType });
  const db = ctx.db<typeof schema>();
  await db.delete(schema.photoImages).where(eq(schema.photoImages.photoId, id));
  await db.insert(schema.photoImages).values({ photoId: id, imageBase64, mimeType });
  await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, id));
  return key;
}
// 照片撤销: the previous picture itself, snapshotted on the server before
// an edit overwrites it (the bytes are already here, so nothing extra is
// uploaded). Newest 12 steps, byte-capped; stacks never leave the server,
// the client only ever sees how many steps there are.
const PHOTO_HISTORY_STEPS = 12;
type PhotoSnapshot = { imageBase64: string; mimeType: string; width: number; height: number };
function photoSnapshotOf(entry: string | undefined): PhotoSnapshot | null {
  try {
    const v = JSON.parse(entry ?? "") as Partial<PhotoSnapshot>;
    return v.imageBase64 && v.mimeType
      ? { imageBase64: v.imageBase64, mimeType: v.mimeType, width: v.width ?? 0, height: v.height ?? 0 }
      : null;
  } catch { return null; }
}
async function currentPhotoSnapshot(ctx: Ctx, id: number, doc: PhotoDoc): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const [image] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, id)).limit(1);
  return image
    ? JSON.stringify({ imageBase64: image.imageBase64, mimeType: image.mimeType, width: doc.width, height: doc.height })
    : null;
}
const historyCountsSchema = z.object({ past: z.number(), future: z.number() });
const countsOf = (h: UndoHistory) => ({ past: h.past.length, future: h.future.length });
const photoSummarySchema = z.object({
  id: z.number(), title: z.string(), origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(), favorite: z.boolean(), note: z.string().nullable(),
  document: z.string(), imageUrl: z.string().nullable(),
  created_at: z.string(), updated_at: z.string(),
});
async function photoSummary(ctx: Ctx, row: Row) {
  return {
    id: row.id, title: row.title, origin: row.origin, source_id: row.sourceId,
    favorite: row.favorite, note: row.note, document: row.document,
    imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}

// ---- 照片和涂画联动 ----
// There really was a hidden linkage, and it only showed sometimes: a 底图
// layer points at the photo's own id, and a photo edit rewrites that same
// row, so the sketch under it changed too — but the open page caches each
// 底图 picture once, so it only appeared after a reopen or on another
// screen. The user asked for a visible switch instead, off by default:
// off, taking/uploading/opening/editing a photo never touches 涂画 (a
// photo already under a sketch is frozen to a copy before it is edited in
// place, so even a reopen shows the sketch exactly as it was); on, a new
// current photo goes into the layer chosen beside the switch (底图 by
// default) and edits to the photo that is in the sketch follow. Linkage
// changes that one layer only: if a different photo replaces content
// there, just that layer's old content goes into the 临时文件夹 first
// (photo bytes frozen, seven days by default); every other layer, the
// 底图 included, stays in the original work. Editing the photo already
// in the sketch files no copy per
// stroke: the strokes are untouched and the photo's own undo walks back.
const photoLinkResultSchema = z.object({
  changed: z.boolean(),
  history_id: z.number().nullable(),
  retention_days: z.number(),
  message: z.string(),
  // Null is 底图（最底下，默认）; otherwise the existing layer chosen
  // beside the switch. No confirmation state: linkage runs at once,
  // changes that layer only, and files just its old content if any.
  layer_id: z.string().nullable(),
  layer_name: z.string(),
});
type PhotoLinkResult = z.infer<typeof photoLinkResultSchema>;
function photoLinkResult(
  retentionDays: number,
  patch: Partial<PhotoLinkResult> = {},
): PhotoLinkResult {
  return {
    changed: false, history_id: null, retention_days: retentionDays, message: "",
    layer_id: null, layer_name: "", ...patch,
  };
}
type SketchLayerDoc = {
  id: string; name: string; visible: boolean; opacity: number; shapes: unknown[];
  image: { drawingId: number; x: number; y: number; width: number; height: number } | null;
  photoLink?: boolean;
  aiLink?: boolean;
};
type SketchDocRow = Record<string, unknown> & {
  kind: "sketch"; width: number; height: number; originX: number; originY: number;
  layers: SketchLayerDoc[]; currentLayer: string;
};
const layerUid = () => Math.random().toString(36).slice(2, 9);
function sketchDocOf(row: Row): SketchDocRow | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row.document) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (parsed.kind !== "sketch") return null;
  const round = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  const width = Math.min(2700, Math.max(300, round(parsed.width, 900)));
  const height = Math.min(3300, Math.max(300, round(parsed.height, 1500)));
  const originX = Math.min(2000, Math.max(-2000, round(parsed.originX, 0)));
  const originY = Math.min(2000, Math.max(-2000, round(parsed.originY, 0)));
  const opacityOf = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 1;
  const imageOf = (raw: unknown): SketchLayerDoc["image"] => {
    const image = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const drawingId = typeof image.drawingId === "number" && Number.isInteger(image.drawingId) && image.drawingId > 0
      ? image.drawingId : null;
    return drawingId
      ? {
          drawingId,
          x: round(image.x, originX), y: round(image.y, originY),
          width: Math.min(2700, Math.max(1, round(image.width, width))),
          height: Math.min(3300, Math.max(1, round(image.height, height))),
        }
      : null;
  };
  let layers: SketchLayerDoc[];
  if (Array.isArray(parsed.layers) && parsed.layers.length) {
    layers = parsed.layers.slice(0, 12).map((raw, i) => {
      const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const image = imageOf(l.image);
      return {
        id: typeof l.id === "string" && l.id.trim() ? l.id : layerUid(),
        name: typeof l.name === "string" && l.name.trim() ? l.name.trim().slice(0, 24) : `图层 ${i + 1}`,
        visible: l.visible !== false,
        opacity: opacityOf(l.opacity),
        shapes: Array.isArray(l.shapes) ? l.shapes : [],
        image,
        ...(l.photoLink === true && image ? { photoLink: true } : {}),
        ...(l.aiLink === true && image && l.photoLink !== true ? { aiLink: true } : {}),
      };
    });
  } else {
    // Old flat sketch, migrated the way the board migrates it.
    const bg = (parsed.background && typeof parsed.background === "object" ? parsed.background : {}) as Record<string, unknown>;
    const image = imageOf(bg);
    layers = [
      ...(image ? [{ id: layerUid(), name: "底图", visible: bg.visible !== false, opacity: opacityOf(bg.opacity), shapes: [], image }] : []),
      { id: layerUid(), name: "图层 1", visible: true, opacity: 1, shapes: Array.isArray(parsed.shapes) ? parsed.shapes : [], image: null },
    ];
  }
  const current = layers.find((l) => l.id === parsed.currentLayer) ?? layers[layers.length - 1];
  const doc: SketchDocRow = {
    ...parsed, kind: "sketch", width, height, originX, originY, layers,
    currentLayer: current?.id ?? "",
  };
  syncSketchCompat(doc);
  return doc;
}
function uniqueSketchLayerName(layers: SketchLayerDoc[], base: string): string {
  const names = layers.map((l) => l.name);
  if (base !== "图层" && !names.includes(base)) return base;
  for (let n = base === "图层" ? 1 : 2; ; n++) {
    if (!names.includes(`${base} ${n}`)) return `${base} ${n}`;
  }
}
/** One frozen copy of a photo's current bytes, shared by every sketch
 *  that pointed at it. It stays protected from cleanup for as long as a
 *  sketch still has it underneath (see openIds). */
async function frozenPhotoCopy(ctx: Ctx, photo: Row, cache: Map<number, number>): Promise<number> {
  const kept = cache.get(photo.id);
  if (kept) return kept;
  const doc = photoDoc(photo);
  const db = ctx.db<typeof schema>();
  const [image] = doc
    ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, photo.id)).limit(1)
    : [];
  if (!doc || !image) return photo.id;
  const now = new Date();
  const [inserted] = await db.insert(schema.drawings).values({
    title: `${photo.title} · 涂画底图`.slice(0, 80),
    document: JSON.stringify({
      ...doc, sunnyRequest: "", sunnyStatus: "idle", sunnyError: "",
      editLog: [...(doc.editLog ?? []).slice(-39), "涂画底图冻结副本：照片区之后怎么改，这张不动"],
    }),
    sourceId: photo.id, folderId: (await ensureTempFolder(ctx)).id, tags: "[]",
    createdAt: now, updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) return photo.id;
  await storePhotoImage(ctx, inserted.id, image.imageBase64, image.mimeType);
  cache.set(photo.id, inserted.id);
  return inserted.id;
}
/** The same sketch with every photo layer pointing at a frozen copy, so
 *  editing those photos later can never rewrite this version. AI pictures
 *  are never edited in place, so they need no copy. */
async function frozenSketchDoc(ctx: Ctx, doc: SketchDocRow, cache = new Map<number, number>()): Promise<SketchDocRow> {
  const layers: SketchLayerDoc[] = [];
  for (const layer of doc.layers) {
    const row = layer.image ? await drawingById(ctx, layer.image.drawingId) : null;
    layers.push(row && layer.image && photoDoc(row)
      ? { ...layer, image: { ...layer.image, drawingId: await frozenPhotoCopy(ctx, row, cache) } }
      : layer);
  }
  const next: SketchDocRow = { ...doc, layers };
  syncSketchCompat(next);
  return next;
}
/** 联动关着时, a photo edited in place must not move any sketch that has
 *  it underneath — not the open one, not one filed in a folder, not after
 *  a reopen. Repoint those sketches at one frozen copy first. */
async function freezePhotoInSketches(ctx: Ctx, photoId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings)
    .where(like(schema.drawings.document, '%"drawingId"%'));
  const cache = new Map<number, number>();
  for (const row of rows) {
    const doc = sketchDocOf(row);
    if (!doc?.layers.some((l) => l.image?.drawingId === photoId)) continue;
    const frozen = await frozenSketchDoc(ctx, doc, cache);
    // Bumping updated_at is what tells an open screen its copy is behind;
    // without it the next stroke would autosave the live photo id back.
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(frozen), updatedAt: new Date() })
      .where(eq(schema.drawings.id, row.id));
  }
}
/** The sketch with a linked picture in its chosen layer, or why not.
 *  Linkage changes that one layer only. An existing layer id is the
 *  target exactly where it sits: a different picture replaces that
 *  layer's old content (returned so the caller can file just that layer
 *  in the 临时文件夹 first), while every other layer — the 底图
 *  included — keeps its picture, strokes, order and settings. That is
 *  what lets an AI picture sit on a layer above an existing 底图.
 *  Null is the default 底图: the marked layer already at the very
 *  bottom, or a new linkage layer created there without touching the
 *  layers above it. The same picture already in the target keeps that
 *  layer's strokes; only visibility/opacity/selection may follow the
 *  operation. An id the open sketch no longer has falls back to 底图.
 *  Null back means nothing needs to change. */
function sketchWithLinkedImage(
  doc: SketchDocRow,
  imageId: number,
  kind: "photo" | "ai",
  targetLayerId: string | null,
  opts: { opacity: number; selection: "keep" | "target" | "drawing"; preserveSame: boolean },
): {
  doc: SketchDocRow; layerId: string | null; layerName: string;
  replacedLayer: SketchLayerDoc | null;
} | { error: string } | null {
  const mark = kind === "photo" ? "photoLink" as const : "aiLink" as const;
  const sheet = { drawingId: imageId, x: doc.originX, y: doc.originY, width: doc.width, height: doc.height };
  const selected = targetLayerId ? doc.layers.find((l) => l.id === targetLayerId) : undefined;
  // Default means the bottom itself, never a marked layer higher up
  // dragged down over the user's order.
  const slot = !selected && doc.layers[0]?.[mark] === true ? doc.layers[0] : undefined;
  if (opts.preserveSame) {
    // Editing the same photo already in the chosen layer follows it
    // where it is: a layer the user hid or faded stays that way.
    const correct = selected
      ? selected[mark] === true && selected.image?.drawingId === imageId
      : !!slot && slot.image?.drawingId === imageId;
    if (correct) return null;
  }
  if (!selected && !slot && doc.layers.length >= 12) {
    return { error: `涂画已经 12 层了，${kind === "photo" ? "照片" : "AI 图"}没联动过去；先删掉一层，或在联动开关那里选一个已有图层，涂画原来的内容一点没动` };
  }
  const existing = selected ?? slot;
  const samePicture = existing?.image?.drawingId === imageId;
  const replacedLayer = existing && !samePicture && (existing.image || existing.shapes.length)
    ? existing
    : null;
  const targetOf = (l: SketchLayerDoc): SketchLayerDoc => ({
    id: l.id, name: l.name, visible: true, opacity: opts.opacity,
    // A different picture replaces this layer, not the sketch: its old
    // image and strokes are the one layer filed in the 临时文件夹.
    shapes: samePicture ? l.shapes : [],
    image: sheet,
    ...(kind === "photo" ? { photoLink: true } : { aiLink: true }),
  });
  let target: SketchLayerDoc;
  let layers: SketchLayerDoc[];
  if (existing) {
    target = targetOf(existing);
    layers = doc.layers.map((l) => (l.id === existing.id ? target : l));
  } else {
    target = targetOf({
      id: layerUid(),
      name: uniqueSketchLayerName(doc.layers, kind === "photo" ? "照片联动" : "AI图"),
      visible: true, opacity: opts.opacity, shapes: [], image: null,
    });
    layers = [target, ...doc.layers];
  }
  if (JSON.stringify(layers) === JSON.stringify(doc.layers)) return null;
  const drawing = layers.find((l) => l.id === doc.currentLayer && !l.image)
    ?? [...layers].reverse().find((l) => !l.image);
  const currentLayer = opts.selection === "target"
    ? target.id
    : opts.selection === "drawing"
      ? drawing?.id ?? target.id
      : layers.some((l) => l.id === doc.currentLayer) ? doc.currentLayer : target.id;
  const next: SketchDocRow = { ...doc, layers, currentLayer };
  syncSketchCompat(next);
  return {
    doc: next,
    layerId: selected?.id ?? null,
    layerName: selected ? selected.name : "底图（最底下）",
    replacedLayer,
  };
}
/** File just the layer a linkage is about to replace — never the whole
 *  sketch. The archive is a one-layer sketch on the same sheet, photo
 *  bytes frozen, in the 临时文件夹 with retention counted from now;
 *  the original work stays open with every other layer in place, and
 *  its undo stack also walks back to before the linkage. */
async function keepReplacedLayerInTemp(
  ctx: Ctx,
  row: Row,
  doc: SketchDocRow,
  layer: SketchLayerDoc | null,
  temp: Awaited<ReturnType<typeof ensureTempFolder>>,
  what: string,
  now: Date,
): Promise<number | null> {
  if (!layer) return null;
  const only: SketchDocRow = { ...doc, layers: [layer], currentLayer: layer.id };
  syncSketchCompat(only);
  const frozen = await frozenSketchDoc(ctx, only);
  const suffix = ` · 「${layer.name}」联动前`;
  const [inserted] = await ctx.db<typeof schema>().insert(schema.drawings).values({
    title: `${row.title.slice(0, Math.max(0, 80 - suffix.length))}${suffix}`,
    document: JSON.stringify(frozen),
    origin: row.origin,
    sourceId: row.id,
    favorite: row.favorite,
    folderId: temp.id,
    tags: row.tags,
    note: `这是${what}之前「${layer.name}」这一层原来的内容，只留这一层；涂画其他图层包括底图都留在原作品里，没有整幅进临时文件夹。点开能单独看这一层，原作品点撤销也能退回联动前。`,
    createdAt: now,
    updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("这一层原来的内容没能先放进临时文件夹，所以这次没有联动，涂画一点没动。");
  return inserted.id;
}
function replacedLayerKeptText(favorite: boolean, retentionDays: number): string {
  return favorite
    ? "它收藏过，不会自动删除，随时能去素材管理临时文件夹找到这一层"
    : retentionDays > 0
      ? `${retentionDays} 天内能去素材管理临时文件夹找到这一层（想长留就提到其他文件夹或收藏），没提走才自动删除`
      : "临时文件夹现在不自动删除，随时能去素材管理找到这一层";
}
function sketchWithPhoto(
  doc: SketchDocRow,
  photoId: number,
  mode: "link" | "trace",
  targetLayerId: string | null,
) {
  return sketchWithLinkedImage(doc, photoId, "photo", targetLayerId, mode === "link"
    ? { opacity: 1, selection: "keep", preserveSame: true }
    : { opacity: 0.45, selection: "drawing", preserveSame: false });
}
/** Bring a photo into the open sketch's chosen layer, in place. Only
 *  that layer changes: its old content, if a different photo replaces
 *  it, is filed alone in the 临时文件夹 first; the original work, its
 *  folder/title/tags and every other layer (底图 included) stay exactly
 *  where they were, with the previous document on the undo stack. */
async function putPhotoIntoSketch(
  ctx: Ctx,
  photoId: number,
  mode: "link" | "trace",
  targetLayerId?: string | null,
): Promise<PhotoLinkResult> {
  const temp = await ensureTempFolder(ctx);
  const quiet = photoLinkResult(temp.retentionDays);
  const photo = await drawingById(ctx, photoId);
  if (!photo || !photoDoc(photo)) return quiet;
  const db = ctx.db<typeof schema>();
  const board = await ensureBoard(ctx);
  const open = await drawingById(ctx, board.sketchId);
  const row = open && !open.trashedAt && modeOf(open.document) === "sketch" ? open : null;
  const blank: SketchDocRow = (() => {
    const layer: SketchLayerDoc = { id: layerUid(), name: "图层 1", visible: true, opacity: 1, shapes: [], image: null };
    const doc: SketchDocRow = {
      kind: "sketch", width: 900, height: 1500, originX: 0, originY: 0,
      layers: [layer], currentLayer: layer.id,
    };
    syncSketchCompat(doc);
    return doc;
  })();
  const doc = (row ? sketchDocOf(row) : null) ?? blank;
  const made = sketchWithPhoto(doc, photoId, mode, targetLayerId === undefined ? board.photoLinkLayerId : targetLayerId);
  if (!made || (!("error" in made) && JSON.stringify(made.doc) === JSON.stringify(doc))) return quiet;
  if ("error" in made) return { ...quiet, message: made.error };
  const now = new Date();
  let id = row?.id ?? null;
  let historyId: number | null = null;
  if (id == null) {
    const [inserted] = await db.insert(schema.drawings).values({
      title: "涂画草稿", document: JSON.stringify(made.doc), isDraft: true,
      folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
    }).returning({ id: schema.drawings.id });
    if (!inserted) return { ...quiet, message: "照片没联动到涂画，请再试一次" };
    id = inserted.id;
  } else if (row) {
    try {
      historyId = await keepReplacedLayerInTemp(
        ctx, row, doc, made.replacedLayer, temp,
        mode === "link" ? "照片联动到涂画所选图层" : "照片半透明放进涂画所选图层描摹",
        now,
      );
    } catch (e) {
      return { ...quiet, message: e instanceof Error ? e.message : "这一层原来的内容没能先放进临时文件夹，所以这次没有联动，涂画一点没动。" };
    }
    const history = await undoHistoryOf(ctx, id);
    await storeUndoHistory(ctx, id, trimHistory([...history.past, JSON.stringify(doc)], []));
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(made.doc), isDraft: true, trashedAt: null, updatedAt: now })
      .where(eq(schema.drawings.id, id));
  }
  await patchBoard(ctx, { sketchId: id, pendingPhotoLink: null });
  ctx.invalidateQueries();
  const done = mode === "link"
    ? `照片已联动到涂画的「${made.layerName}」`
    : `照片已半透明放进涂画的「${made.layerName}」描摹`;
  return {
    ...quiet, changed: true, history_id: historyId,
    layer_id: made.layerId, layer_name: made.layerName,
    message: historyId != null && row
      ? `${done}；只换了这一层，其他图层包括底图都保留不动。这一层原来的内容先单独放进临时文件夹了，${replacedLayerKeptText(row.favorite, temp.retentionDays)}，原作品点撤销也能退回联动前`
      : `${done}；只动了这一层，其他图层包括底图都保留不动`,
  };
}
/** A photo became the current one: with the switch on it links over,
 *  with it off 涂画 is not even looked at. */
async function linkCurrentPhoto(ctx: Ctx, photoId: number): Promise<PhotoLinkResult> {
  const board = await ensureBoard(ctx);
  if (!board.photoLink) {
    return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
  }
  return putPhotoIntoSketch(ctx, photoId, "link");
}
/** A photo is about to be rewritten in place (an edit, or its undo).
 *  Off: freeze it out of every sketch first. On: a photo not in the open
 *  sketch links over before the edit, so the previous sketch filed in the
 *  临时文件夹 is really the one from before; a photo already in there
 *  simply follows, strokes untouched, no copy per stroke. */
async function beforePhotoRewrite(ctx: Ctx, photoId: number): Promise<PhotoLinkResult> {
  const board = await ensureBoard(ctx);
  if (!board.photoLink) {
    await freezePhotoInSketches(ctx, photoId);
    return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
  }
  return putPhotoIntoSketch(ctx, photoId, "link");
}
async function quietPhotoLink(ctx: Ctx): Promise<PhotoLinkResult> {
  return photoLinkResult((await ensureTempFolder(ctx)).retentionDays);
}
/** A chosen linkage layer must be a layer of the sketch open now; null
 *  is always 底图（最底下，默认）. */
async function checkedLinkLayerId(
  ctx: Ctx,
  board: Awaited<ReturnType<typeof ensureBoard>>,
  layerId: string | null,
): Promise<{ id: string | null; name: string }> {
  if (!layerId) return { id: null, name: "底图（最底下）" };
  const open = await drawingById(ctx, board.sketchId);
  const doc = open && !open.trashedAt ? sketchDocOf(open) : null;
  const layer = doc?.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error("这个图层不在当前涂画里了，联动图层先不动；请重新选一个，或选底图（最底下）。");
  return { id: layer.id, name: layer.name };
}
async function currentPhotoRow(ctx: Ctx, board: Awaited<ReturnType<typeof ensureBoard>>) {
  const open = await drawingById(ctx, board.photoId);
  if (open && !open.trashedAt && photoDoc(open)) return open;
  return (await ctx.db<typeof schema>().select().from(schema.drawings)
    .where(and(like(schema.drawings.document, '%"kind":"photo"%'), isNull(schema.drawings.trashedAt)))
    .orderBy(desc(schema.drawings.updatedAt), desc(schema.drawings.id)).limit(20))
    .find((r) => photoDoc(r)) ?? null;
}

// ---- AI图和涂画单向联动 ----
// A prompt has no way back from strokes, so this linkage only ever runs
// AI图 → 涂画: the switch (off by default) offers the current AI picture,
// each new generation and each picked history record to the sketch, and
// the two hand buttons （放到画板继续画 / 半透明描摹） travel the same road.
// Sketch edits never touch the AI picture, prompt or history. The layer
// rule is the photo one: 底图 at the very bottom by default, or the
// existing layer chosen beside the AI switch. There is no confirmation
// popup and the whole sketch is never filed away: only the chosen layer
// changes, just its old content goes to the 临时文件夹 if a different
// picture replaces it, and every other layer — 底图 included — stays.
const aiLinkResultSchema = z.object({
  ok: z.boolean(),
  changed: z.boolean(),
  history_id: z.number().nullable(),
  retention_days: z.number(),
  sketch_id: z.number().nullable(),
  message: z.string(),
  layer_id: z.string().nullable(),
  layer_name: z.string(),
});
type AiLinkResult = z.infer<typeof aiLinkResultSchema>;
async function putAiIntoSketch(
  ctx: Ctx,
  imageId: number,
  mode: "draw" | "trace",
  targetLayerId?: string | null,
): Promise<AiLinkResult> {
  const temp = await ensureTempFolder(ctx);
  const board = await ensureBoard(ctx);
  const quiet: AiLinkResult = {
    ok: false, changed: false, history_id: null,
    retention_days: temp.retentionDays, sketch_id: board.sketchId, message: "",
    layer_id: null, layer_name: "",
  };
  const found = await drawingById(ctx, imageId);
  if (!found || !aiMeta(found)) return { ...quiet, message: "这张 AI 图没找到，涂画原来的内容一点没动" };
  if (!found.imageBlobKey) return { ...quiet, message: "这一条只有覆盖前留下的提示词、还没有图片，先生成一张再联动；涂画原来的内容一点没动" };
  const image = await restoreRow(ctx, found);
  const db = ctx.db<typeof schema>();
  const open = await drawingById(ctx, board.sketchId);
  const row = open && !open.trashedAt && modeOf(open.document) === "sketch" ? open : null;
  const blank: SketchDocRow = (() => {
    const layer: SketchLayerDoc = { id: layerUid(), name: "图层 1", visible: true, opacity: 1, shapes: [], image: null };
    const doc: SketchDocRow = {
      kind: "sketch", width: 900, height: 1500, originX: 0, originY: 0,
      layers: [layer], currentLayer: layer.id,
    };
    syncSketchCompat(doc);
    return doc;
  })();
  const doc = (row ? sketchDocOf(row) : null) ?? blank;
  const wantedLayerId = targetLayerId === undefined ? board.aiLinkLayerId : targetLayerId;
  const selectedLayer = wantedLayerId ? doc.layers.find((l) => l.id === wantedLayerId) : undefined;
  const layerId = selectedLayer?.id ?? null;
  const layerName = selectedLayer ? selectedLayer.name : "底图（最底下）";
  const madeResult = sketchWithLinkedImage(doc, image.id, "ai", wantedLayerId, mode === "trace"
    ? { opacity: 0.45, selection: "drawing", preserveSame: false }
    : { opacity: 1, selection: "target", preserveSame: false });
  if (!madeResult) {
    return {
      ...quiet, ok: true, layer_id: layerId, layer_name: layerName,
      message: `这张 AI 图已经在涂画的「${layerName}」里了，涂画原来的内容一点没动`,
    };
  }
  if ("error" in madeResult) return { ...quiet, layer_id: layerId, layer_name: layerName, message: madeResult.error };
  const made = madeResult.doc;
  const now = new Date();
  const done = mode === "trace"
    ? `AI 图已半透明放进涂画的「${madeResult.layerName}」描摹；只动了这一层，其他图层包括底图都保留不动`
    : `AI 图已导到涂画的「${madeResult.layerName}」，现在选中的就是这一层，可以直接画和擦；只动了这一层，其他图层包括底图都保留不动`;
  let id = row?.id ?? null;
  let historyId: number | null = null;
  if (id == null) {
    const [inserted] = await db.insert(schema.drawings).values({
      title: "涂画草稿", document: JSON.stringify(made), isDraft: true,
      folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
    }).returning({ id: schema.drawings.id });
    if (!inserted) return { ...quiet, message: "AI 图没导到涂画，请再试一次" };
    id = inserted.id;
  } else if (row) {
    try {
      historyId = await keepReplacedLayerInTemp(
        ctx, row, doc, madeResult.replacedLayer, temp,
        "AI 图单向联动导到涂画所选图层", now,
      );
    } catch (e) {
      return { ...quiet, sketch_id: row.id, message: e instanceof Error ? e.message : "这一层原来的内容没能先放进临时文件夹，所以这次没有联动，涂画一点没动。" };
    }
    const history = await undoHistoryOf(ctx, id);
    await storeUndoHistory(ctx, id, trimHistory([...history.past, JSON.stringify(doc)], []));
    await db.update(schema.drawings)
      .set({ document: JSON.stringify(made), isDraft: true, trashedAt: null, updatedAt: now })
      .where(eq(schema.drawings.id, id));
  }
  await patchBoard(ctx, { sketchId: id });
  ctx.invalidateQueries();
  return {
    ...quiet, ok: true, changed: true, history_id: historyId, sketch_id: id,
    layer_id: madeResult.layerId, layer_name: madeResult.layerName,
    message: historyId != null && row
      ? `${done}。这一层原来的内容先单独放进临时文件夹了，${replacedLayerKeptText(row.favorite, temp.retentionDays)}，原作品点撤销也能退回联动前`
      : done,
  };
}



// ---- 实时视频帧 ----
// One frame every 1.5 seconds, each a real work in the system 临时文件夹
// (7 days by default, the daily cleanup plus pruneLiveFrames enforce it),
// rolling: only the newest 100 unfavourited frames stay, about 150 seconds.
// Picking one for 照片区 copies its bytes into a new photo, so the copy
// survives the roll. Favourites are exempt, as everywhere else.
const LIVE_FRAME_LIMIT = 100;
type LiveFrameDoc = { kind: "liveframe"; width: number; height: number };
function liveFrameDoc(row: Row): LiveFrameDoc | null {
  try {
    const doc = JSON.parse(row.document) as LiveFrameDoc;
    return doc.kind === "liveframe" ? doc : null;
  } catch { return null; }
}
async function liveFrameRows(ctx: Ctx): Promise<Row[]> {
  const temp = await ensureTempFolder(ctx);
  const rows = await ctx.db<typeof schema>().select().from(schema.drawings)
    .where(like(schema.drawings.document, '%"kind":"liveframe"%'))
    .orderBy(asc(schema.drawings.createdAt), asc(schema.drawings.id));
  return rows.filter((r) => r.folderId === temp.id && !r.trashedAt && liveFrameDoc(r));
}
/** The pre-v1.2 single latest frame becomes the first frame in the folder. */
async function adoptLegacyLiveFrame(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const [legacy] = await db.select().from(schema.liveFrame).where(eq(schema.liveFrame.id, 1)).limit(1);
  if (!legacy) return;
  const temp = await ensureTempFolder(ctx);
  const [ins] = await db.insert(schema.drawings).values({
    title: "实时帧（之前的最新一帧）",
    document: JSON.stringify({ kind: "liveframe", width: 0, height: 0 }),
    folderId: temp.id, tags: "[]", createdAt: legacy.capturedAt, updatedAt: legacy.capturedAt,
  }).returning({ id: schema.drawings.id });
  if (ins) await storePhotoImage(ctx, ins.id, legacy.imageBase64, legacy.mimeType);
  await db.delete(schema.liveFrame).where(eq(schema.liveFrame.id, 1));
}
/** Expired frames go, then the oldest beyond the newest 100. Returns what is left. */
async function pruneLiveFrames(ctx: Ctx): Promise<{ rows: Row[]; deleted: number[] }> {
  const temp = await ensureTempFolder(ctx);
  let rows = await liveFrameRows(ctx);
  const deleted: number[] = [];
  if (temp.retentionDays > 0) {
    const cutoff = Date.now() - temp.retentionDays * 86_400_000;
    // updated_at, not captured_at: the two are the same for a frame nobody
    // touched, and a frame fetched back out of the bin starts its days
    // again instead of being pruned the moment it returns.
    for (const row of rows.filter((r) => !r.favorite && r.updatedAt.getTime() < cutoff)) {
      await deleteRow(ctx, row.id); deleted.push(row.id);
    }
    rows = rows.filter((r) => !deleted.includes(r.id));
  }
  // The roll drops the longest-untouched first, so a frame just fetched
  // back out of the bin is not the one the next capture pushes out.
  const rolling = rows.filter((r) => !r.favorite)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id - b.id);
  for (const row of rolling.slice(0, Math.max(0, rolling.length - LIVE_FRAME_LIMIT))) {
    await deleteRow(ctx, row.id); deleted.push(row.id);
  }
  return { rows: rows.filter((r) => !deleted.includes(r.id)), deleted };
}
const liveFrameSchema = z.object({
  id: z.number(), title: z.string(),
  // number counts from the oldest frame still kept, from_newest from the
  // latest (1 is the latest); both shift as frames roll, id and time do not.
  number: z.number(), from_newest: z.number(),
  captured_at: z.string(), imageUrl: z.string().nullable(),
  width: z.number(), height: z.number(), favorite: z.boolean(),
});
async function liveFrameSummaries(ctx: Ctx, rows: Row[]) {
  return Promise.all(rows.map(async (row, i) => {
    const doc = liveFrameDoc(row);
    return {
      id: row.id, title: row.title, number: i + 1, from_newest: rows.length - i,
      captured_at: row.createdAt.toISOString(),
      imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
      width: doc?.width ?? 0, height: doc?.height ?? 0, favorite: row.favorite,
    };
  }));
}

// ---- 音频区 ----
type AudioDoc = {
  kind: "audio"; duration: number; originalName?: string; originalFormat?: string;
  storedFormat?: string; audioBlobKey?: string; editLog?: string[]; transcript?: string;
  sunnyRequest?: string; sunnyStatus?: string; sunnyError?: string; sourceNote?: string;
  // 生成方案: which scheme made this one (music or sfx) and the exact
  // description it was made from, so several schemes for one description
  // sit together in 方案对比 and the user can hear which fits.
  generationScheme?: string; generationSchemeLabel?: string; generationPrompt?: string;
  generationKind?: "music" | "sfx";
  // The file this was made to go with (配合选中的声音, on by default in
  // the settings sheet): the one file picked in the 声音列表, when there
  // was one. Field name kept from when it was always the newest recording.
  generationRecordingId?: number;
  // Where this file sits in the 声音列表. One row per sound and nothing
  // is ever overwritten: the original recording/upload stays exactly as
  // it came in, every processing (manual or Muse) lands as its own
  // "processed" row, every generation or found file as its own row too,
  // so the user can go back to the original and try another way. Rows
  // from before this field are told apart by sourceId / generationScheme.
  soundKind?: "original" | "processed" | "generated" | "free";
  // For a processed row: the title of the file it was made from and what
  // was done, so the list reads without chasing ids.
  derivedFromTitle?: string; processLabel?: string;
  // Speech read by a 音色包: which pack (name kept in words, so deleting
  // the pack later never blanks the row) and the exact text it read.
  voicePackId?: number; voicePackName?: string; spokenText?: string;
};
/** The music generation schemes the user can tick, one independent audio
 *  per ticked scheme. Every one is a synthesis method the cloud machine
 *  can really run (Python waveform synthesis + FFmpeg, or an available
 *  open-source audio tool) — different timbres and arrangements, never a
 *  claimed AI model or a real instrument recording that is not there. */
const MUSIC_SCHEMES = {
  melody: {
    label: "旋律合成",
    how: "旋律合成：柔和的合成音色，主旋律清楚好记，和弦垫底、低音跟和声走、轻鼓点打拍子，像普通关卡背景音乐那样完整编排",
  },
  chiptune: {
    label: "8-bit 芯片音",
    how: "8-bit 芯片音：只用方波主旋律、三角波低音、方波琶音和噪声鼓，音色干脆、没有混响糊成一团，是老游戏机那种复古声音",
  },
  piano: {
    label: "钢琴式",
    how: "钢琴式合成：用带衰减的谐波合成出钢琴式音色（不是真钢琴录音），旋律加分解和弦伴奏，可以带一点轻弦乐式长音，抒情、干净，不加鼓机重节拍",
  },
  ambient: {
    label: "环境氛围",
    how: "环境氛围：缓慢变化的长音垫底、稀疏的高音点缀和大混响，没有强节拍、没有抢耳的主旋律，适合当背景氛围循环",
  },
  electronic: {
    label: "电子节奏",
    how: "电子节奏：合成贝斯线、鼓机式节拍（底鼓/军鼓/踩镲）和快速琶音，节奏感强、推进感明显，适合动作关卡",
  },
  orchestral: {
    label: "管弦式编排",
    how: "管弦式编排：用合成长音分出弦乐式声部、铜管式主旋律、低音和定音鼓式重拍（都是合成音色，不是真乐团录音），气势大、层次多，适合城堡、首领战这类场面",
  },
} as const;
type MusicScheme = keyof typeof MUSIC_SCHEMES;
/** The same idea for 音效, chosen in the same little settings sheet. */
const SFX_SCHEMES = {
  realistic: {
    label: "写实合成",
    how: "写实合成：用噪声、滤波和包络模拟真实材质发出的声音（金属、木头、水、风这些按描述来），尽量像真的，但不冒充真实录音",
  },
  retro: {
    label: "8-bit 复古",
    how: "8-bit 复古：只用方波、三角波和噪声做短促的电子声，老游戏机那种哔哔声、跳跃声、金币声",
  },
  cartoon: {
    label: "卡通夸张",
    how: "卡通夸张：音高大幅滑动、弹性包络，弹跳、滑稽、夸张的动画式音效",
  },
  ui: {
    label: "界面提示音",
    how: "界面提示音：干净的正弦或铃声式短音，短、清楚、不刺耳，适合按钮、确认、奖励提示",
  },
  cinematic: {
    label: "电影感",
    how: "电影感：多层叠加加低频重击和大混响，厚重有气势，适合爆炸、开门、首领出场这类场面",
  },
} as const;
type SfxScheme = keyof typeof SFX_SCHEMES;
const audioGenerationSchema = z.object({
  music: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral"])),
  sfx: z.array(z.enum(["realistic", "retro", "cartoon", "ui", "cinematic"])),
  // 配合选中的声音: on by default, the user can untick it in the sheet.
  with_recording: z.boolean(),
});
/** The ticked schemes from the settings sheet, kept in the shared board
 *  settings so every device generates the same way; defaults when the
 *  user has never opened the sheet. */
function audioGenerationSettings(settings: string): z.infer<typeof audioGenerationSchema> {
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T[]): T[] => {
    const got = Array.isArray(v) ? [...new Set(v.filter((x): x is T => allowed.includes(x as T)))] : [];
    return got.length ? got : fallback;
  };
  let raw: { music?: unknown; sfx?: unknown; with_recording?: unknown } = {};
  try { raw = (JSON.parse(settings || "{}") as { audioGeneration?: typeof raw }).audioGeneration ?? {}; } catch { /* defaults */ }
  return {
    music: pick(raw.music, Object.keys(MUSIC_SCHEMES) as MusicScheme[], ["melody"]),
    sfx: pick(raw.sfx, Object.keys(SFX_SCHEMES) as SfxScheme[], ["realistic"]),
    with_recording: raw.with_recording !== false,
  };
}
function audioDoc(row: Row): AudioDoc | null {
  try { const d = JSON.parse(row.document) as AudioDoc; return d.kind === "audio" ? d : null; }
  catch { return null; }
}
function checkAudioDocument(document: string): AudioDoc {
  let d: AudioDoc;
  try { d = JSON.parse(document) as AudioDoc; } catch { throw new Error("音频编辑状态不是有效的 JSON"); }
  if (d.kind !== "audio") throw new Error("音频 document 的 kind 必须是 audio");
  return d;
}
async function storeAudio(ctx: Ctx, id: number, doc: AudioDoc, base64: string, mimeType: string) {
  const key = `audios/${id}-current`;
  await ctx.blobs.put(key, base64ToBytes(base64), { contentType: mimeType });
  const db = ctx.db<typeof schema>();
  await db.delete(schema.audioFiles).where(eq(schema.audioFiles.audioId, id));
  await db.insert(schema.audioFiles).values({ audioId: id, audioBase64: base64, mimeType });
  await db.update(schema.drawings).set({ document: JSON.stringify({ ...doc, audioBlobKey: key }) })
    .where(eq(schema.drawings.id, id));
}
const audioSummarySchema = z.object({
  id: z.number(), title: z.string(), origin: z.enum(["user", "sunny"]),
  source_id: z.number().nullable(), favorite: z.boolean(), note: z.string().nullable(),
  document: z.string(), url: z.string().nullable(), created_at: z.string(), updated_at: z.string(),
});
async function audioSummary(ctx: Ctx, row: Row) {
  const key = audioDoc(row)?.audioBlobKey;
  return {
    id: row.id, title: row.title, origin: row.origin, source_id: row.sourceId,
    favorite: row.favorite, note: row.note, document: row.document,
    url: key ? await blobUrl(ctx, key) : null,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}

/** 音色包: a voice extracted once from a picked sound and kept as its
 *  own file in the 音色 subfolder under 素材管理's 音频区 default folder
 *  (permanent), independent of the file it came from — the original
 *  recording can be deleted and the pack still reads text, picked
 *  straight from the pack list with no re-extraction. Making one is
 *  quick: the browser picks the clearest stretch of speech, cleans it
 *  to 24kHz mono and measures it in seconds, no model training; what
 *  takes time is each synthesis on the cloud machine. Honest contents:
 *  zero-shot voice models work from a short reference clip (or an
 *  embedding tied to one specific model, which would be useless to
 *  every other tool), so the pack seals that cleaned clip — bytes in
 *  audio_files under the pack's own id, `audioBlobKey` named as in an
 *  audio doc so copying a pack in 素材管理 copies its voice too — plus
 *  the measured features, the words spoken in the clip when the user
 *  wrote them, and when consent was ticked (own or family voice only,
 *  never impersonation). `sourceTitle` is words only, no pointer, so
 *  deleting the original can never break the pack. */
type VoicePackFeatures = {
  pitchMedianHz: number | null; pitchLowHz: number | null; pitchHighHz: number | null;
  speechRatio: number; speechSeconds: number; rmsDb: number;
};
type VoicePackDoc = {
  kind: "voicepack"; duration: number; sampleRate: number; audioBlobKey?: string;
  sourceTitle: string; referenceText: string; consentAt: string;
  features: VoicePackFeatures;
};
function voicePackDoc(row: Row): VoicePackDoc | null {
  try { const d = JSON.parse(row.document) as VoicePackDoc; return d.kind === "voicepack" ? d : null; }
  catch { return null; }
}
const voicePackFeaturesSchema = z.object({
  pitchMedianHz: z.number().min(30).max(1000).nullable(),
  pitchLowHz: z.number().min(30).max(1000).nullable(),
  pitchHighHz: z.number().min(30).max(1000).nullable(),
  speechRatio: z.number().min(0).max(1),
  speechSeconds: z.number().min(0).max(31),
  rmsDb: z.number().min(-90).max(0),
});
const voicePackSummarySchema = z.object({
  id: z.number(), name: z.string(), source_title: z.string(),
  duration: z.number(), sample_rate: z.number(), reference_text: z.string(),
  consent_at: z.string(), features: voicePackFeaturesSchema,
  reference_url: z.string().nullable(), folder_id: z.number().nullable(),
  favorite: z.boolean(), created_at: z.string(), updated_at: z.string(),
});
async function voicePackSummary(ctx: Ctx, row: Row) {
  const d = voicePackDoc(row);
  return {
    id: row.id, name: row.title, source_title: d?.sourceTitle ?? "",
    duration: d?.duration ?? 0, sample_rate: d?.sampleRate ?? 0,
    reference_text: d?.referenceText ?? "", consent_at: d?.consentAt ?? "",
    features: d?.features ?? {
      pitchMedianHz: null, pitchLowHz: null, pitchHighHz: null,
      speechRatio: 0, speechSeconds: 0, rmsDb: -90,
    },
    reference_url: d?.audioBlobKey ? await blobUrl(ctx, d.audioBlobKey) : null,
    folder_id: row.folderId, favorite: row.favorite,
    created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
  };
}
/** The pack picked in 音频区, remembered in the shared board settings so
 *  every device sees the same voice selected and opening a pack from
 *  素材管理 lands on it. */
function selectedVoicePackId(settings: string): number | null {
  try {
    const v = (JSON.parse(settings || "{}") as { voicePackId?: unknown }).voicePackId;
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  } catch { return null; }
}

const folderSchema = z.object({
  id: z.number(),
  name: z.string(),
  parent_id: z.number().nullable(),
  kind: z.enum(["project", "temp", "default"]),
  area: z.string().nullable(),
  retention_days: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
function folderSummary(row: FolderRow) {
  return {
    id: row.id,
    name: row.name,
    parent_id: row.parentId,
    kind: row.kind,
    area: row.area,
    retention_days: row.retentionDays,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

// ---- 多设备：同一份云端内容，每台自己的标签页和视角，一台当前操控 ----
// The content is one cloud board: board_state points at the open work of
// each kind, and every screen heartbeat carries those pointers back so a
// screen that is behind fetches the newer document (never its tab, its
// pan/zoom or its 3D camera — those are the screen's own). The device
// list is only about screens: which are open, where each is looking, and
// which one Sunny is discussing / landing new versions on.
type DeviceRow = typeof schema.boardDevices.$inferSelect;
// A heartbeat every two seconds while the board is open; a hidden tab is
// throttled to about one a minute, so the window covers that too. Past it
// the screen leaves the online list by itself (its row stays, so its name
// and its own view are there when it comes back).
const DEVICE_ONLINE_MS = 90_000;
const VOICE_FRESH_MS = 12 * 3_600_000;
// Tab, display area and camera are temporary parameters of opening the
// board on that screen, nothing to do with the 2D/3D/photo content: a day
// offline and they are cleared (the device's name stays so it is still
// recognised), and a screen gone for a season is dropped altogether.
const DEVICE_PARAMS_TTL_MS = 24 * 3_600_000;
const DEVICE_ROW_TTL_MS = 90 * 24 * 3_600_000;
const DEVICE_GUIDANCE =
  "默认规则：用户手动选了操控设备就听手动的；没手动选时，默认是同时打开语音聊天、也打开小卓画板的那台。" +
  "画板页面拿不到 Muse 语音聊天开在哪台的信号，所以 Sunny 知道当前语音聊天在哪台设备上时，要按名称/类型/屏幕在 devices 里认出同一台（在线的），调用 setVoiceChatDevice 标记它；认不出、或有几台同类分不清，就问用户是哪台，不要猜。" +
  "说话的设备没打开画板时（比如对着手机说话、画板只在电脑或 iPad 上），从在线设备里按用户说的选一台，调用 setControlDevice；只有一台在线时它就是默认的。" +
  "内容是云端同一份、各台自动同步（涂画/像素2D/像素3D/3D/AI图/照片/视频/音频都一样），选设备不分内容：它决定讨论以哪台当前标签页为准、Sunny 写回的新版本在哪台显示（用户正停在画布区才自动打开，已在其他区不拽人、只提示已同步），其他台内容照样更新但不被带去别的标签页。" +
  "devices 只列在线的（约一分半没心跳自动移出，名字和它自己的视角还记着）；手动选的那台离线时临时按自动规则回退、它回来再恢复手动的，control.manual_name 还会告诉你选的是哪台。" +
  "每台的标签页、涂画/像素2D 平移缩放、3D 视角和左下角坐标字号是临时显示参数，按设备分别存在服务端（views）、不写进作品本身，互不覆盖，离线满一天自动过期清理（只留设备名字），不影响任何 2D/3D/照片内容；没有跟随模式，不要把一台的视角套到另一台。" +
  "两台同时改同一幅以最新保存为准，被顶掉的那一版服务端会塞进撤销历史，点撤销能找回来。" +
  "想知道用户现在在哪台设备、停在哪个小卓画板标签页、正在操作什么界面，直接读 current_interface：它就是当前选中操控设备的实时临时参数（设备名、area、中文 area_label、current_title、是否可见、涂画/像素2D/3D 打开的作品 id、它自己的平移缩放/3D 相机/坐标字号 views、最近心跳和最近操作时间），画板打开着约每2秒更新、切标签页立即更新；devices 里每台也都有同样的 area/area_label/current_title/views。current_interface 不是屏幕截图：要看界面里的真实内容，按 area 再 fresh-read——sketch/pixel/pixel3d/three 用 getLatestDrawing（或按对应 id getDrawing），ai 用 getAiState，photo 用 getCurrentPhoto，video 用 getVideoState，audio 用 getCurrentAudio，live 用 listLiveFrames/getLiveFrame，gallery 用 listDrawings/listFolders，settings 看本结果的 devices/control，help 就知道用户在看帮助。讨论或修改前先读 current_interface，再 fresh-read 对应最新数据，不要凭记忆。";
const AREA_LABELS: Record<string, string> = {
  sketch: "涂画", pixel: "像素2D", pixel3d: "像素3D", three: "3D", ai: "AI图",
  photo: "照片区", video: "视频区", audio: "音频区", live: "实时视频",
  gallery: "素材管理", settings: "设置", help: "帮助",
};
const flatViewSchema = z.object({ scale: z.number(), x: z.number(), y: z.number() });
const deviceViewsSchema = z.object({
  sketch: flatViewSchema,
  pixel: flatViewSchema,
  camera: z.object({
    yaw: z.number(), pitch: z.number(), distance: z.number(),
    tx: z.number(), ty: z.number(), tz: z.number(),
  }),
  // Bottom-left size/coordinate readout, this screen only. Old kept views
  // have none and take the very small default.
  coordinateFontSize: z.number().int().min(8).max(18).default(10),
});
const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  custom_name: z.string().nullable(),
  inferred_name: z.string(),
  kind: z.enum(["phone", "tablet", "computer", "unknown"]),
  detail: z.string(),
  area: z.string(),
  area_label: z.string(),
  current_title: z.string(),
  sketch_id: z.number().nullable(),
  pixel_id: z.number().nullable(),
  three_id: z.number().nullable(),
  visible: z.boolean(),
  online: z.boolean(),
  // This screen's own display area, kept per device on the server.
  views: deviceViewsSchema.nullable(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  last_interaction_at: z.string().nullable(),
});
const syncMetaSchema = z.object({
  id: z.number(),
  title: z.string(),
  origin: z.enum(["user", "sunny"]),
  updated_at: z.string(),
}).nullable();
const deviceControlSchema = z.object({
  server_now: z.string(),
  devices: z.array(deviceSchema),
  // The selected screen's live interface, lifted out so Sunny can read
  // where the user is without searching the device list first.
  current_interface: deviceSchema.nullable(),
  control: z.object({
    device_id: z.string().nullable(),
    // manual 用户选的 · voice 语音聊天同机 · only_online 只有一台在线 ·
    // recent 多台在线又不知道语音在哪台时最近操作的那台 · none 没有在线的
    source: z.enum(["manual", "voice", "only_online", "recent", "none"]),
    manual_device_id: z.string().nullable(),
    manual_name: z.string().nullable(),
    manual_online: z.boolean(),
    voice_device_id: z.string().nullable(),
    voice_at: z.string().nullable(),
  }),
  // What the cloud board currently holds, so each screen can tell whether
  // its own copy is behind and fetch just the document that changed.
  sync: z.object({
    sketch: syncMetaSchema,
    pixel: syncMetaSchema,
    three: syncMetaSchema,
    retention_days: z.number(),
    // 照片和涂画联动开关, one board-wide switch (off by default), so every
    // screen shows the same 开/关 within a heartbeat.
    photo_link: z.boolean(),
    // AI图和涂画单向联动开关 (AI图 → 涂画 only, off by default), likewise.
    ai_link: z.boolean(),
    photo_link_layer_id: z.string().nullable(),
    ai_link_layer_id: z.string().nullable(),
  }),
  guidance: z.string(),
});
function deviceViews(row: DeviceRow): z.infer<typeof deviceViewsSchema> | null {
  try {
    const parsed = deviceViewsSchema.safeParse(JSON.parse(row.viewState || "{}"));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
function deviceSummary(row: DeviceRow, now: number) {
  return {
    id: row.id,
    name: row.customName?.trim() || row.inferredName,
    custom_name: row.customName,
    inferred_name: row.inferredName,
    kind: row.kind,
    detail: row.detail,
    area: row.area,
    area_label: AREA_LABELS[row.area] ?? row.area,
    current_title: row.currentTitle,
    sketch_id: row.sketchId,
    pixel_id: row.pixelId,
    three_id: row.threeId,
    visible: row.visible,
    online: now - row.lastSeenAt.getTime() <= DEVICE_ONLINE_MS,
    views: deviceViews(row),
    first_seen_at: row.firstSeenAt.toISOString(),
    last_seen_at: row.lastSeenAt.toISOString(),
    last_interaction_at: row.lastInteractionAt ? row.lastInteractionAt.toISOString() : null,
  };
}
async function deviceControlState(ctx: Ctx): Promise<z.infer<typeof deviceControlSchema>> {
  const db = ctx.db<typeof schema>();
  const board = await ensureBoard(ctx);
  const now = Date.now();
  await db.update(schema.boardDevices)
    .set({ viewState: "{}", area: "sketch", currentTitle: "", sketchId: null, pixelId: null, threeId: null, visible: false, lastInteractionAt: null })
    .where(and(lt(schema.boardDevices.lastSeenAt, new Date(now - DEVICE_PARAMS_TTL_MS)), ne(schema.boardDevices.viewState, "{}")));
  await db.delete(schema.boardDevices)
    .where(lt(schema.boardDevices.lastSeenAt, new Date(now - DEVICE_ROW_TTL_MS)));
  const rows = await db.select().from(schema.boardDevices).orderBy(desc(schema.boardDevices.lastSeenAt)).limit(24);
  const all = rows.map((r) => deviceSummary(r, now));
  // A device is one open client, not a device type: two phones (or two
  // computers, or two browsers on one machine) are two rows with their
  // own temporary parameters, numbered in the order they first appeared
  // so the list can tell Android 手机 1 from Android 手机 2. A name the
  // user gave one screen is left alone unless it collides too.
  const byName = new Map<string, typeof all>();
  all.forEach((d) => byName.set(d.name, [...(byName.get(d.name) ?? []), d]));
  byName.forEach((same) => {
    if (same.length < 2) return;
    [...same]
      .sort((a, b) => a.first_seen_at.localeCompare(b.first_seen_at) || a.id.localeCompare(b.id))
      .forEach((d, i) => { d.name = `${d.name} ${i + 1}`; });
  });
  // The list is the online list: a screen that stopped heartbeating
  // leaves it by itself instead of lingering as a grey maybe.
  const online = all.filter((d) => d.online);
  const manual = all.find((d) => d.id === board.controlDeviceId) ?? null;
  const voiceFresh = board.voiceDeviceAt != null && now - board.voiceDeviceAt.getTime() <= VOICE_FRESH_MS;
  const voice = voiceFresh ? all.find((d) => d.id === board.voiceDeviceId) ?? null : null;
  // 最近操作 only breaks the tie when nobody has said where the voice chat
  // is; the guidance tells Sunny to mark the voice device instead of
  // trusting this guess when it knows better.
  const recent = [...online].sort((a, b) =>
    Number(b.visible) - Number(a.visible)
    || (b.last_interaction_at ?? "").localeCompare(a.last_interaction_at ?? "")
    || b.last_seen_at.localeCompare(a.last_seen_at))[0] ?? null;
  // A hand-picked screen that went offline does not leave Sunny talking
  // to nobody: the automatic rule takes over until it comes back, and the
  // hand-picked choice itself is kept, not erased.
  const chosen = manual?.online
    ? { id: manual.id, source: "manual" as const }
    : voice?.online
      ? { id: voice.id, source: "voice" as const }
      : online.length === 1 && online[0]
        ? { id: online[0].id, source: "only_online" as const }
        : recent
          ? { id: recent.id, source: "recent" as const }
          : { id: null, source: "none" as const };
  const meta = async (id: number | null, kind: Mode) => {
    const row = await drawingById(ctx, id);
    return row && !row.trashedAt && modeOf(row.document) === kind
      ? { id: row.id, title: row.title, origin: row.origin, updated_at: row.updatedAt.toISOString() }
      : null;
  };
  return {
    server_now: new Date(now).toISOString(),
    devices: online,
    current_interface: online.find((d) => d.id === chosen.id) ?? null,
    control: {
      device_id: chosen.id,
      source: chosen.source,
      manual_device_id: manual?.id ?? null,
      manual_name: manual?.name ?? null,
      manual_online: manual?.online ?? false,
      voice_device_id: voice?.id ?? null,
      voice_at: voice && board.voiceDeviceAt ? board.voiceDeviceAt.toISOString() : null,
    },
    sync: {
      sketch: await meta(board.sketchId, "sketch"),
      pixel: await meta(board.pixelId, "pixel"),
      three: await meta(board.threeId, "three"),
      retention_days: board.retentionDays,
      photo_link: board.photoLink,
      ai_link: board.aiLink,
      photo_link_layer_id: board.photoLinkLayerId,
      ai_link_layer_id: board.aiLinkLayerId,
    },
    guidance: DEVICE_GUIDANCE,
  };
}
async function deviceById(ctx: Ctx, id: string): Promise<DeviceRow | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.boardDevices).where(eq(schema.boardDevices.id, id)).limit(1);
  return row ?? null;
}

/** Two screens editing the same work at once: the latest save wins, but
 *  the version it landed on top of is never lost — when the saving screen
 *  says which cloud version it started from and the row has moved since,
 *  the overwritten document goes into the undo history and back to the
 *  saving screen, so one 撤销 shows the other screen's version. */
async function rescueOverwritten(ctx: Ctx, existing: Row, baseUpdatedAt: string | null | undefined, incoming: string): Promise<string | null> {
  if (!baseUpdatedAt || existing.updatedAt.toISOString() === baseUpdatedAt || existing.document === incoming) return null;
  const history = await undoHistoryOf(ctx, existing.id);
  if (history.past[history.past.length - 1] !== existing.document) {
    await storeUndoHistory(ctx, existing.id, trimHistory([...history.past, existing.document], history.future));
  }
  return existing.document;
}

/** Image works a sketch document needs in order to render whole. */
function sketchImageIds(document: string): number[] {
  try {
    const doc = JSON.parse(document) as {
      kind?: string;
      background?: { drawingId?: unknown } | null;
      layers?: { image?: { drawingId?: unknown } | null }[];
    };
    if (doc.kind !== "sketch") return [];
    return [doc.background?.drawingId, ...(doc.layers ?? []).map((l) => l.image?.drawingId)]
      .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

function storedDocumentList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * What 「清空垃圾桶」 may really remove. The system 临时文件夹 holds more
 * than work the user already deleted: new work starts there too, including
 * what is open right now, and a sketch kept in a project folder may still
 * point at an original picture sitting in temp. Emptying it therefore
 * permanently removes every confirmed temp work — deleted or not,
 * favourite or not — except work currently open/in use/being processed
 * and pictures still needed by a work that will remain (its undo history
 * included). That keeps the one-tap cleanup from blanking a canvas or
 * leaving a retained sketch with a hole in it.
 */
async function tempFolderEmptyPlan(ctx: Ctx) {
  const board = await ensureBoard(ctx);
  const temp = await ensureTempFolder(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.drawings);
  const historyRows = await db.select().from(schema.undoHistories);
  const devices = await db.select().from(schema.boardDevices);
  const rowMap = new Map(rows.map((row) => [row.id, row]));
  const tempRows = rows.filter((row) => row.folderId === temp.id);
  const inUse = new Set<number>();
  const addInUse = (id: number | null | undefined, allowTrashed = false) => {
    if (id == null) return;
    const row = rowMap.get(id);
    if (row && (allowTrashed || !row.trashedAt)) inUse.add(id);
  };

  [
    board.sketchId, board.pixelId, board.threeId, board.aiImageId,
    board.videoSourceId, board.pendingSourceId,
  ].forEach((id) => addInUse(id));
  // 照片区/音频区 show the newest work when their pointer is empty or stale,
  // so that fallback is just as much "currently open" as a stored pointer.
  const newest = (matches: (row: Row) => boolean) => rows
    .filter((row) => !row.trashedAt && matches(row))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id)[0];
  const pointedPhoto = board.photoId == null ? undefined : rowMap.get(board.photoId);
  addInUse(pointedPhoto && !pointedPhoto.trashedAt && photoDoc(pointedPhoto)
    ? pointedPhoto.id
    : newest((row) => !!photoDoc(row))?.id);
  const pointedAudio = board.audioId == null ? undefined : rowMap.get(board.audioId);
  addInUse(pointedAudio && !pointedAudio.trashedAt && audioDoc(pointedAudio)
    ? pointedAudio.id
    : newest((row) => !!audioDoc(row))?.id);
  const now = Date.now();
  devices
    .filter((device) => now - device.lastSeenAt.getTime() <= DEVICE_ONLINE_MS)
    .forEach((device) => [device.sketchId, device.pixelId, device.threeId].forEach((id) => addInUse(id)));
  rows.forEach((row) => {
    if (
      videoDoc(row)?.status === "pending"
      || photoDoc(row)?.sunnyStatus === "pending"
      || audioDoc(row)?.sunnyStatus === "pending"
    ) addInUse(row.id, true);
  });

  const histories = new Map(historyRows.map((history) => [history.drawingId, history]));
  const remaining = new Set(rows.filter((row) => row.folderId !== temp.id || inUse.has(row.id)).map((row) => row.id));
  const referenced = new Set<number>();
  const queue = [...remaining];
  const visited = new Set<number>();
  while (queue.length) {
    const id = queue.shift();
    if (id == null || visited.has(id)) continue;
    visited.add(id);
    const row = rowMap.get(id);
    if (!row) continue;
    const history = histories.get(id);
    const documents = [
      row.document,
      ...(history ? [...storedDocumentList(history.past), ...storedDocumentList(history.future)] : []),
    ];
    documents.flatMap(sketchImageIds).forEach((imageId) => {
      if (!rowMap.has(imageId) || remaining.has(imageId)) return;
      remaining.add(imageId);
      referenced.add(imageId);
      queue.push(imageId);
    });
  }

  const [sources, photoBytes, audioBytes, blobs] = await Promise.all([
    db.select().from(schema.videoSourceImages),
    db.select().from(schema.photoImages),
    db.select().from(schema.audioFiles),
    ctx.blobs.list(),
  ]);
  const sourceBytes = new Map(sources.map((row) => [row.videoId, row.imageBase64.length]));
  const photoByteCounts = new Map(photoBytes.map((row) => [row.photoId, row.imageBase64.length]));
  const audioByteCounts = new Map(audioBytes.map((row) => [row.audioId, row.audioBase64.length]));
  const historyByteCounts = new Map(historyRows.map((row) => [row.drawingId, row.past.length + row.future.length]));
  const blobSizes = new Map(blobs.map((blob) => [blob.key, blob.sizeBytes]));
  const ownBytes = new Map<number, number>();
  const blobUsers = new Map<string, Set<number>>();
  rows.forEach((row) => {
    ownBytes.set(row.id,
      row.document.length
      + (sourceBytes.get(row.id) ?? 0)
      + (photoByteCounts.get(row.id) ?? 0)
      + (audioByteCounts.get(row.id) ?? 0)
      + (historyByteCounts.get(row.id) ?? 0));
    const keys = [...new Set([
      row.imageBlobKey,
      videoDoc(row)?.videoBlobKey,
      audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey,
    ].filter((key): key is string => !!key))];
    keys.forEach((key) => {
      const users = blobUsers.get(key) ?? new Set<number>();
      users.add(row.id);
      blobUsers.set(key, users);
    });
  });
  const bytesFor = (ids: number[]) => {
    const deleting = new Set(ids);
    return ids.reduce((total, id) => total + (ownBytes.get(id) ?? 0), 0)
      + [...blobUsers.entries()]
        .filter(([, users]) => [...users].every((id) => deleting.has(id)))
        .reduce((total, [key]) => total + (blobSizes.get(key) ?? 0), 0);
  };

  const eligible = tempRows.filter((row) => !remaining.has(row.id));
  return {
    tempRows,
    eligible,
    keptOpen: tempRows.filter((row) => inUse.has(row.id)),
    keptReferenced: tempRows.filter((row) => referenced.has(row.id) && !inUse.has(row.id)),
    bytesFor,
  };
}

// ---- 素材管理复制/移动（勾选的作品，和整个文件夹） ----
// One planning rule for both: the destination is looked at first, every
// same-name clash comes back as a conflict for the interface to ask about
// one by one （替换这一个 / 不替换， with a tick for "后面遇到重名的也这样
// 处理"), and only then does anything move. Replacing never destroys the
// old work: it goes into the 临时文件夹 bin marked 已删除, so it can be
// fetched back inside the retention (7 days by default). A name is the
// work's title (its filename), whatever its type; work already in the
// bin does not count as a clash. Copying into the folder something
// already sits in makes a 「副本」; moving there is a no-op.
type TransferOp = "copy" | "move";
const nameKey = (title: string) => title.trim().toLowerCase();

function copyName(title: string, taken: Map<string, number>): string {
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${title} 副本` : `${title} 副本 ${n}`;
    if (!taken.has(nameKey(next))) return next;
  }
}

type TransferItem = {
  id: number; title: string; target_title: string;
  status: "ready" | "conflict" | "skip"; conflict_count: number; reason: string;
};

async function planTransfer(
  ctx: Ctx, op: TransferOp, ids: number[], folderId: number | null,
): Promise<TransferItem[]> {
  const db = ctx.db<typeof schema>();
  const light = await db.select({
    id: schema.drawings.id, title: schema.drawings.title,
    folderId: schema.drawings.folderId, trashedAt: schema.drawings.trashedAt,
  }).from(schema.drawings);
  // Names already in the destination, then names this batch itself will
  // put there — two checked works with one name clash with each other too,
  // and the user is asked about the second one just the same.
  const taken = new Map<string, number>();
  light.filter((r) => r.folderId === folderId && !r.trashedAt)
    .forEach((r) => taken.set(nameKey(r.title), (taken.get(nameKey(r.title)) ?? 0) + 1));
  const items: TransferItem[] = [];
  for (const id of [...new Set(ids)]) {
    const row = await drawingById(ctx, id);
    if (!row) {
      items.push({ id, title: "", target_title: "", status: "skip", conflict_count: 0, reason: "没找到" });
      continue;
    }
    const base = { id, title: row.title, target_title: row.title, conflict_count: 0, reason: "" };
    if (op === "copy" && videoDoc(row)?.status === "pending") {
      items.push({ ...base, status: "skip", reason: "还在生成，生成好再复制" });
      continue;
    }
    if (row.folderId === folderId && !row.trashedAt) {
      if (op === "move") {
        items.push({ ...base, status: "skip", reason: "已经在这个文件夹里" });
      } else {
        const target = copyName(row.title, taken);
        taken.set(nameKey(target), 1);
        items.push({ ...base, target_title: target, status: "ready" });
      }
      continue;
    }
    if (row.folderId === folderId && op === "move") {
      items.push({ ...base, status: "skip", reason: "已经在这个文件夹里" });
      continue;
    }
    const count = taken.get(nameKey(row.title)) ?? 0;
    if (count > 0) {
      items.push({ ...base, status: "conflict", conflict_count: count });
    } else {
      taken.set(nameKey(row.title), 1);
      items.push({ ...base, status: "ready" });
    }
  }
  return items;
}

/** The bytes of a blob, copied to the new work's own key so editing one
 *  can never change the other. If the store will not hand the bytes back,
 *  the key is shared instead and deleteRow keeps it until the last row
 *  using it goes. */
async function copyBlob(ctx: Ctx, key: string, newKey: string): Promise<string> {
  try {
    const r = await fetch(await ctx.blobs.getUrl(key));
    if (!r.ok) return key;
    const bytes = await r.arrayBuffer();
    if (!bytes.byteLength) return key;
    const head = await ctx.blobs.head(key).catch(() => null);
    await ctx.blobs.put(newKey, bytes, {
      contentType: head?.contentType || r.headers.get("content-type") || "application/octet-stream",
    });
    return newKey;
  } catch {
    return key;
  }
}

/** A whole independent copy of one work: document, picture/video/audio
 *  bytes, the photo/audio bytes kept in the database, a video's source
 *  picture, tags, note, favourite mark and undo history. The copy is
 *  ordinary work in the destination (never a draft, never in the bin,
 *  no source pointer a later video rotation could prune it by); a sketch
 *  still points at the same 底图 originals, which the board already
 *  freezes before an in-place photo edit. */
async function copyDrawingRow(
  ctx: Ctx, row: Row, folderId: number | null, title: string,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const [inserted] = await db.insert(schema.drawings).values({
    title, document: row.document, origin: row.origin, sourceId: null,
    isDraft: false, note: row.note, favorite: row.favorite,
    folderId, tags: row.tags, trashedAt: null, sentAt: null,
    createdAt: now, updatedAt: now,
  }).returning({ id: schema.drawings.id });
  if (!inserted) throw new Error(`「${row.title}」没复制上，请再试一次。`);
  const id = inserted.id;
  const [photo] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, row.id)).limit(1);
  const [audio] = await db.select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1);
  const [videoSource] = await db.select().from(schema.videoSourceImages).where(eq(schema.videoSourceImages.videoId, row.id)).limit(1);
  const [history] = await db.select().from(schema.undoHistories).where(eq(schema.undoHistories.drawingId, row.id)).limit(1);
  if (videoSource) {
    await db.insert(schema.videoSourceImages)
      .values({ videoId: id, imageBase64: videoSource.imageBase64, mimeType: videoSource.mimeType });
  }
  if (history) {
    await db.insert(schema.undoHistories)
      .values({ drawingId: id, past: history.past, future: history.future, updatedAt: now });
  }
  let doc: Record<string, unknown> | null = null;
  try { doc = JSON.parse(row.document) as Record<string, unknown>; } catch { doc = null; }
  let docChanged = false;
  if (doc?.sunnyStatus === "pending") { doc.sunnyStatus = "idle"; docChanged = true; }
  const videoKey = videoDoc(row)?.videoBlobKey;
  if (doc && videoKey) {
    const ext = videoKey.split(".").pop();
    doc.videoBlobKey = await copyBlob(ctx, videoKey, `videos/${id}.${ext && ext.length <= 5 ? ext : "mp4"}`);
    docChanged = true;
  }
  if (audio) {
    const audioDocument = (doc ?? { kind: "audio", duration: 0 }) as unknown as AudioDoc;
    await storeAudio(ctx, id, audioDocument, audio.audioBase64, audio.mimeType);
    docChanged = false;
  } else if (doc && (audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey)) {
    doc.audioBlobKey = await copyBlob(ctx, audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "", `audios/${id}-current`);
    docChanged = true;
  }
  if (docChanged && doc) {
    await db.update(schema.drawings).set({ document: JSON.stringify(doc) }).where(eq(schema.drawings.id, id));
  }
  if (photo) {
    await storePhotoImage(ctx, id, photo.imageBase64, photo.mimeType);
  } else if (row.imageBlobKey) {
    const canvas = ["sketch", "pixel", "three"].includes(modeOf(row.document));
    const key = await copyBlob(ctx, row.imageBlobKey, canvas ? `drawings/${id}.png` : `copies/${id}-image`);
    await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, id));
  }
  return id;
}

/** Put every same-name work in the destination into the bin, ready for
 *  the one replacing it. Looked up at the moment of replacing, so a work
 *  this same batch just put there is replaced just the same. */
async function trashSameName(
  ctx: Ctx, folderId: number | null, title: string, exceptId: number,
): Promise<number[]> {
  const rows = await ctx.db<typeof schema>().select().from(schema.drawings);
  const replaced: number[] = [];
  for (const row of rows) {
    if (row.folderId !== folderId || row.trashedAt || row.id === exceptId) continue;
    if (nameKey(row.title) !== nameKey(title)) continue;
    if (await trashRow(ctx, row)) replaced.push(row.id);
  }
  return replaced;
}

async function folderTree(ctx: Ctx, id: number): Promise<FolderRow[]> {
  const folders = await allFolders(ctx);
  const root = folders.find((f) => f.id === id);
  if (!root) return [];
  const out = [root];
  for (let i = 0; i < out.length; i++) {
    folders.filter((f) => f.parentId === out[i]?.id).forEach((f) => out.push(f));
  }
  return out;
}

type FolderConflict = { id: number; title: string; conflict_count: number; where: string };
type FolderTransferPlan = {
  status: "ready" | "conflict" | "skip"; title: string; target_title: string;
  reason: string; work_count: number; folder_count: number;
  merge: boolean; conflicts: FolderConflict[];
};

/** Which existing folder each source folder merges into: a same-name
 *  folder already under the destination takes the contents in, and
 *  same-name subfolders under it merge the same way, all the way down.
 *  The 临时文件夹 never takes folders, so a clash with it is no match. */
async function folderMergeMatches(
  ctx: Ctx, folder: FolderRow, parentId: number | null, tree: FolderRow[],
): Promise<Map<number, FolderRow>> {
  const folders = await allFolders(ctx);
  const matched = new Map<number, FolderRow>();
  const top = folders.find(
    (f) => f.parentId === parentId && f.kind !== "temp" && f.id !== folder.id
      && nameKey(f.name) === nameKey(folder.name),
  );
  if (!top) return matched;
  matched.set(folder.id, top);
  for (const old of tree) {
    const target = matched.get(old.id);
    if (!target) continue;
    tree.filter((f) => f.parentId === old.id).forEach((child) => {
      const same = folders.find(
        (f) => f.parentId === target.id && nameKey(f.name) === nameKey(child.name),
      );
      if (same) matched.set(child.id, same);
    });
  }
  return matched;
}

async function planFolderTransfer(
  ctx: Ctx, op: TransferOp, folderId: number, parentId: number | null,
): Promise<FolderTransferPlan> {
  const folder = await folderById(ctx, folderId);
  const empty = { title: "", target_title: "", work_count: 0, folder_count: 0, merge: false, conflicts: [] as FolderConflict[] };
  if (!folder) return { ...empty, status: "skip", reason: "这个文件夹没找到" };
  const tree = await folderTree(ctx, folderId);
  const treeIds = new Set(tree.map((f) => f.id));
  const rows = await ctx.db<typeof schema>().select({
    id: schema.drawings.id, title: schema.drawings.title,
    folderId: schema.drawings.folderId, trashedAt: schema.drawings.trashedAt,
  }).from(schema.drawings);
  const base = {
    title: folder.name, target_title: folder.name, reason: "",
    work_count: rows.filter((r) => r.folderId != null && treeIds.has(r.folderId) && !r.trashedAt).length,
    folder_count: tree.length, merge: false, conflicts: [] as FolderConflict[],
  };
  if (op === "move" && folder.kind !== "project") {
    return { ...base, status: "skip", reason: folder.kind === "temp" ? "临时文件夹是系统自带的，不能移动" : "默认文件夹和标签区对应，不能移动" };
  }
  if (parentId != null) {
    const parent = await folderById(ctx, parentId);
    if (!parent) return { ...base, status: "skip", reason: "要放去的文件夹没找到" };
    if (parent.kind === "temp") return { ...base, status: "skip", reason: "临时文件夹里不放文件夹" };
    if (treeIds.has(parentId)) return { ...base, status: "skip", reason: "不能放进它自己或它的子文件夹里" };
  }
  const siblings = (await allFolders(ctx)).filter((f) => f.parentId === parentId);
  const taken = new Map<string, number>();
  siblings.forEach((f) => taken.set(nameKey(f.name), (taken.get(nameKey(f.name)) ?? 0) + 1));
  if (folder.parentId === parentId) {
    if (op === "move") return { ...base, status: "skip", reason: "已经在这里了" };
    return { ...base, status: "ready", target_title: copyName(folder.name, taken) };
  }
  const matched = await folderMergeMatches(ctx, folder, parentId, tree);
  if (!matched.size) {
    // Only the 临时文件夹 can still be in the way; it takes no folders,
    // so the folder lands beside it as a 副本.
    return taken.has(nameKey(folder.name))
      ? { ...base, status: "ready", target_title: copyName(folder.name, taken) }
      : { ...base, status: "ready" };
  }
  // A same-name folder is already there: the contents merge into it,
  // and every file whose name is taken in the folder it lands in is
  // asked about one by one, exactly like checked works.
  const conflicts: FolderConflict[] = [];
  for (const old of tree) {
    const target = matched.get(old.id);
    if (!target) continue;
    const names = new Map<string, number>();
    rows.filter((r) => r.folderId === target.id && !r.trashedAt)
      .forEach((r) => names.set(nameKey(r.title), (names.get(nameKey(r.title)) ?? 0) + 1));
    rows.filter((r) => r.folderId === old.id && !r.trashedAt).forEach((r) => {
      const count = names.get(nameKey(r.title)) ?? 0;
      if (count > 0) conflicts.push({ id: r.id, title: r.title, conflict_count: count, where: target.name });
    });
  }
  return { ...base, status: conflicts.length ? "conflict" : "ready", merge: true, conflicts };
}

/** Remove a folder tree the user replaced or deleted with its contents:
 *  every work in it goes into the 临时文件夹 bin (fetchable back inside
 *  the retention), then the folders themselves go. */
async function removeFolderTree(ctx: Ctx, id: number): Promise<number[]> {
  const db = ctx.db<typeof schema>();
  const tree = await folderTree(ctx, id);
  const treeIds = new Set(tree.map((f) => f.id));
  const rows = await db.select().from(schema.drawings);
  const trashed: number[] = [];
  for (const row of rows) {
    if (row.folderId == null || !treeIds.has(row.folderId)) continue;
    if (await trashRow(ctx, row)) trashed.push(row.id);
  }
  for (const folder of [...tree].reverse()) {
    await db.delete(schema.folders).where(eq(schema.folders.id, folder.id));
  }
  return trashed;
}

/** The original a compact write-back builds on, checked to be the same
 *  kind of work so a wrong id fails loudly instead of filing the new
 *  version in some other work's folder. */
async function compactSource(ctx: Ctx, sourceId: number | null | undefined, kind: Mode, label: string): Promise<Row | null> {
  if (sourceId == null) return null;
  const row = await drawingById(ctx, sourceId);
  if (!row) throw new Error(`sourceId ${sourceId} 指向的原作没找到；不传 sourceId 就是一幅全新的，进临时文件夹`);
  if (modeOf(row.document) !== kind) {
    throw new Error(`sourceId ${sourceId} 指向的不是${label}（是 ${modeOf(row.document)}）；传${label}原作的 id，或者不传 sourceId 新建一幅`);
  }
  return row;
}

/** A compact write-back saves exactly like savePolishedDrawing: a new
 *  Sunny version, the original untouched, in the original's folder (the
 *  临时文件夹 when there is no original), synced to every device and
 *  opened on the control device in its own tab. */
async function saveCompactVersion(
  ctx: Ctx,
  args: { title: string; source: Row | null; document: string; note: string; mode: Mode },
): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const [inserted] = await db
    .insert(schema.drawings)
    .values({
      title: args.title,
      document: args.document,
      origin: "sunny",
      sourceId: args.source?.id ?? null,
      ...(await placeForNewWork(ctx, args.source)),
      note: args.note,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: schema.drawings.id });
  if (!inserted) throw new Error("写回失败，请再试一次");
  await rememberOpen(ctx, args.mode, inserted.id, true);
  ctx.invalidateQueries();
  return inserted.id;
}

/** The 3D scene a compact voxel/model write-back builds on: the
 *  source's own document (space, objects, lines, model, smooth, 联动
 *  switch all preserved unless the call replaces them), or a fresh
 *  default scene when there is no source. */
function threeBaseDoc(source: Row | null): Record<string, unknown> {
  if (source) {
    try {
      const parsed = JSON.parse(source.document) as Record<string, unknown>;
      if (parsed.kind === "three") return parsed;
    } catch { /* fall through to a fresh scene */ }
  }
  return {
    kind: "three", space: { width: 32, depth: 32, height: 32 },
    voxels: [], objects: [], lines: [], view: "voxel",
    model: null, smooth: null, syncViews: true, syncPending: null, voxelsFromModel: false,
  };
}

export const Actions = {
  getBoardState: defineAction({
    description: "取出画板当前状态：涂画、像素画和 3D 各自打开的那幅（含自动保存的草稿）和当前模式；打开小卓画板时靠它恢复。",
    request: z.object({}),
    response: z.object({
      active_mode: z.enum(["sketch", "pixel", "three"]),
      sketch: fullDrawingSchema.nullable(),
      pixel: fullDrawingSchema.nullable(),
      three: fullDrawingSchema.nullable(),
      pending: z.object({ source_id: z.number(), since: z.string() }).nullable(),
      settings: z.string(),
      retention_days: z.number(),
      photo_link: z.boolean(),
      ai_link: z.boolean(),
      photo_link_layer_id: z.string().nullable(),
      ai_link_layer_id: z.string().nullable(),
      // Server-kept undo/redo stacks for the three open documents, so
      // 撤销 works after a reload exactly as it did before it.
      histories: z.object({ sketch: undoHistorySchema, pixel: undoHistorySchema, three: undoHistorySchema }),
    }),
    async handler(ctx) {
      let state = await boardRow(ctx);
      if (!state) {
        // First run after the autosave upgrade: adopt the newest user drawing
        // of each kind so nothing that was already saved looks lost.
        const db = ctx.db<typeof schema>();
        const rows = await db
          .select()
          .from(schema.drawings)
          .where(eq(schema.drawings.origin, "user"))
          .orderBy(desc(schema.drawings.updatedAt))
          .limit(250);
        const sketch = rows.find((r) => !r.trashedAt && modeOf(r.document) === "sketch");
        const pixel = rows.find((r) => !r.trashedAt && modeOf(r.document) === "pixel");
        const three = rows.find((r) => !r.trashedAt && modeOf(r.document) === "three");
        const newestMode = rows[0] ? modeOf(rows[0].document) : "sketch";
        state = await ensureBoard(ctx, newestMode === "pixel" || newestMode === "three" ? newestMode : "sketch");
        if (sketch || pixel || three) {
          await patchBoard(ctx, { sketchId: sketch?.id ?? null, pixelId: pixel?.id ?? null, threeId: three?.id ?? null });
          state = (await boardRow(ctx)) ?? state;
        }
      }
      const open = async (id: number | null) => {
        const row = await drawingById(ctx, id);
        return row && !row.trashedAt ? row : null;
      };
      const sketch = await open(state.sketchId);
      const pixel = await open(state.pixelId);
      const three = await open(state.threeId);
      return {
        active_mode: state.activeMode,
        sketch: sketch ? await fullDrawing(ctx, sketch) : null,
        pixel: pixel ? await fullDrawing(ctx, pixel) : null,
        three: three ? await fullDrawing(ctx, three) : null,
        pending:
          state.pendingSourceId != null && state.pendingSince
            ? { source_id: state.pendingSourceId, since: state.pendingSince.toISOString() }
            : null,
        settings: state.settings,
        retention_days: state.retentionDays,
        photo_link: state.photoLink,
        ai_link: state.aiLink,
        photo_link_layer_id: state.photoLinkLayerId,
        ai_link_layer_id: state.aiLinkLayerId,
        histories: {
          sketch: await undoHistoryOf(ctx, sketch?.id),
          pixel: await undoHistoryOf(ctx, pixel?.id),
          three: await undoHistoryOf(ctx, three?.id),
        },
      };
    },
  }),

  getUndoHistory: defineAction({
    description: "取出某幅涂画/像素2D/3D 在服务端保存的撤销/重做历史（画板从素材管理打开作品时调用，撤销记录跟着作品走，刷新重开都在）。",
    request: z.object({ id: z.number().int().positive() }),
    response: undoHistorySchema,
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !["sketch", "pixel", "three"].includes(modeOf(row.document))) return { past: [], future: [] };
      return undoHistoryOf(ctx, args.id);
    },
  }),

  saveUndoHistory: defineAction({
    description: "保存某幅涂画/像素2D/3D 的撤销/重做历史到服务端（画板每次改动后稍等一下自动调用；最近 40 步、总量有上限），这样刷新、重开、切去聊天再回来撤销都还在。",
    request: z.object({
      id: z.number().int().positive(),
      past: z.array(z.string().max(4_000_000)).max(80),
      future: z.array(z.string().max(4_000_000)).max(80),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !["sketch", "pixel", "three"].includes(modeOf(row.document))) return { ok: false };
      await storeUndoHistory(ctx, args.id, trimHistory(args.past, args.future));
      return { ok: true };
    },
  }),

  updateBoardState: defineAction({
    description: "记住画板当前模式、每个模式打开的画和工具设置（切换模式、新建、打开画作、换工具颜色对称缩放 3D 视角、视频区来源时调用），重开小卓画板能恢复到原处。",
    request: z.object({
      activeMode: z.enum(["sketch", "pixel", "three"]).optional(),
      sketchId: z.number().int().positive().nullable().optional(),
      pixelId: z.number().int().positive().nullable().optional(),
      threeId: z.number().int().positive().nullable().optional(),
      clearPending: z.boolean().optional(),
      settings: z.string().max(20_000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      // Opening a canvas out of the 临时文件夹 bin fetches it back.
      for (const id of [args.sketchId, args.pixelId, args.threeId]) {
        const row = id != null ? await drawingById(ctx, id) : null;
        if (row?.trashedAt) await restoreRow(ctx, row);
      }
      await patchBoard(
        ctx,
        {
          ...(args.activeMode ? { activeMode: args.activeMode } : {}),
          ...(args.sketchId !== undefined ? { sketchId: args.sketchId } : {}),
          ...(args.pixelId !== undefined ? { pixelId: args.pixelId } : {}),
          ...(args.threeId !== undefined ? { threeId: args.threeId } : {}),
          ...(args.clearPending ? { pendingSourceId: null, pendingSince: null } : {}),
          ...(args.settings !== undefined
            ? { settings: mergedSettings((await ensureBoard(ctx)).settings, (() => { try { const v = JSON.parse(args.settings) as unknown; return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; } })()) }
            : {}),
        },
        args.activeMode ?? "sketch",
      );
      return { ok: true };
    },
  }),

  heartbeatBoardDevice: defineAction({
    description: "画板打开期间每两秒一次的心跳（画板自己调用）：登记这台设备还在线、它自己当前停在哪个标签页和打开的作品，拿回全部设备列表、当前操控设备和云端各区内容的最新版本，这台落后了就只取变了的那幅同步过来（标签页和平移缩放视角是本机自己的，不跟着别台走）。",
    request: z.object({
      id: z.string().trim().min(8).max(80),
      inferredName: z.string().trim().min(1).max(40),
      kind: z.enum(["phone", "tablet", "computer", "unknown"]),
      detail: z.string().max(80),
      area: z.enum(["sketch", "pixel", "pixel3d", "three", "ai", "photo", "video", "audio", "live", "gallery", "settings", "help"]),
      currentTitle: z.string().max(80),
      sketchId: z.number().int().positive().nullable(),
      pixelId: z.number().int().positive().nullable(),
      threeId: z.number().int().positive().nullable(),
      visible: z.boolean(),
      // This screen's own display area; null on a first heartbeat with no
      // local copy, so the server's kept view for this device survives.
      views: deviceViewsSchema.nullable(),
      lastInteractionAt: z.number().int().nonnegative().nullable(),
    }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const fields = {
        inferredName: args.inferredName,
        kind: args.kind,
        detail: args.detail,
        area: args.area,
        currentTitle: args.currentTitle,
        sketchId: args.sketchId,
        pixelId: args.pixelId,
        threeId: args.threeId,
        visible: args.visible,
        ...(args.views ? { viewState: JSON.stringify(args.views) } : {}),
        lastInteractionAt: args.lastInteractionAt ? new Date(args.lastInteractionAt) : null,
        lastSeenAt: now,
      };
      if (await deviceById(ctx, args.id)) {
        await db.update(schema.boardDevices).set(fields).where(eq(schema.boardDevices.id, args.id));
      } else {
        await db.insert(schema.boardDevices).values({ id: args.id, ...fields, firstSeenAt: now });
      }
      return deviceControlState(ctx);
    },
  }),

  getDeviceControl: defineAction({
    description: "Sunny 每次讨论或操控小卓画板前先调用：列出同一 Muse 账号现在在线打开着小卓画板的设备（约一分半没心跳自动移出；名称类型浏览器屏幕、每台自己当前标签页 area/中文 area_label、打开的作品 id/标题和它自己的平移缩放/3D 视角 views），并直接给 current_interface——当前选中设备现在停在哪个标签页、正在操作什么界面和作品、是否可见、视角和最近操作时间（约每2秒心跳、切标签立即更新）——还有当前操控设备 control（device_id 和来源 source）和云端各区最新版本，guidance 里写清默认规则。默认操控设备是同时打开语音聊天、也打开小卓画板的那台；用户手动选了就听手动的；跟 Sunny 说话的设备没打开画板时，从在线列表里选一台操控（比如对着手机说话、操控电脑或 iPad 上的画板）。内容云端同一份、各台自动同步，各台标签页和视角可以不同。",
    request: z.object({}),
    response: deviceControlSchema,
    async handler(ctx) {
      return deviceControlState(ctx);
    },
  }),

  setControlDevice: defineAction({
    description: "手动选定当前操控设备（多选一，deviceId 填 getDeviceControl 列表里的设备 id；填 null 回到自动，自动默认是同时打开语音聊天、也打开小卓画板的那台，只有一台在线就是那台）。用户说「操控电脑」「讨论 iPad 上那幅」「手机说话、你改电脑上的」时 Sunny 调用它；画板设置里用户自己点选也走它。内容各台照样同步，选中的那台决定讨论的标签页和 Sunny 新版本在哪台显示（用户正停在画布区才自动打开，已在其他区不拽人、只提示已同步）。",
    request: z.object({ deviceId: z.string().trim().min(8).max(80).nullable() }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (args.deviceId && !(await deviceById(ctx, args.deviceId))) {
        throw new Error("列表里没有这台设备，先用 getDeviceControl 看在线设备再选");
      }
      await patchBoard(ctx, { controlDeviceId: args.deviceId });
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  setVoiceChatDevice: defineAction({
    description: "标记语音聊天现在在哪台设备上（deviceId 填 getDeviceControl 里同一台在线设备的 id，null 清掉）。画板页面拿不到 Muse 麦克风开在哪台的信号，Sunny 知道当前语音聊天在哪台时调用它认领，自动默认就操控这台（前提是它也打开着小卓画板）；认不出或几台同类分不清先问用户，不要猜。用户在画板设置里点「语音聊天在这台」也走它。",
    request: z.object({ deviceId: z.string().trim().min(8).max(80).nullable() }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (args.deviceId && !(await deviceById(ctx, args.deviceId))) {
        throw new Error("列表里没有这台设备，先用 getDeviceControl 看在线设备再标记");
      }
      await patchBoard(ctx, { voiceDeviceId: args.deviceId, voiceDeviceAt: args.deviceId ? new Date() : null });
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  renameBoardDevice: defineAction({
    description: "给一台打开过小卓画板的设备改名（比如「红米手机」「Mac mini」「iPad Pro」，空名字恢复自动认的名字），这样设备列表里几台同类的也分得清，Sunny 按名字选操控设备不会选错。",
    request: z.object({
      deviceId: z.string().trim().min(8).max(80),
      name: z.string().trim().max(30),
    }),
    response: deviceControlSchema,
    async handler(ctx, args) {
      if (!(await deviceById(ctx, args.deviceId))) throw new Error("列表里没有这台设备");
      const db = ctx.db<typeof schema>();
      await db.update(schema.boardDevices)
        .set({ customName: args.name || null })
        .where(eq(schema.boardDevices.id, args.deviceId));
      ctx.invalidateQueries();
      return deviceControlState(ctx);
    },
  }),

  autosaveDrawing: defineAction({
    description: "自动保存草稿：每一笔和每个改画板的操作（清空、撤销/重做、橡皮、形状文字、像素格与填充对称图层帧、3D 增删改）约 120ms 后只传精简数据存进空间数据，空画布也存并去掉旧缩略图，目标 1 秒内完成、失败重试；Sunny 随时能用 getLatestDrawing 看到最新状态。缩略图紧接着由 updateThumbnail 补。",
    request: z.object({
      id: z.number().int().positive().nullable(),
      mode: z.enum(["sketch", "pixel", "three"]),
      title: z.string().trim().min(1).max(80),
      document: z.string().min(2).max(4_000_000),
      pngBase64: z.string().max(8_000_000),
      // The cloud version this screen started from, so a simultaneous
      // edit from another screen is rescued into the undo history.
      baseUpdatedAt: z.string().nullable().optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string(), rescued_document: z.string().nullable() }),
    async handler(ctx, args) {
      checkEditableDocument(args.document, args.mode);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      let id = args.id;
      let existing: Row | null = null;
      if (id != null) {
        existing = await drawingById(ctx, id);
        // Editing Sunny's version autosaves as the user's own copy, never over it.
        if (!existing || existing.origin === "sunny" || modeOf(existing.document) !== args.mode) id = null;
      }
      if (id == null) {
        const [inserted] = await db
          .insert(schema.drawings)
          .values({ title: args.title, document: args.document, isDraft: true, ...(await placeForNewWork(ctx, existing)), createdAt: now, updatedAt: now })
          .returning({ id: schema.drawings.id });
        if (!inserted) throw new Error("自动保存失败");
        id = inserted.id;
      }
      const rescued = existing && id === existing.id
        ? await rescueOverwritten(ctx, existing, args.baseUpdatedAt, args.document)
        : null;
      const imageBlobKey = await storePng(ctx, id, args.pngBase64);
      await db
        .update(schema.drawings)
        .set({
          title: args.title,
          document: args.document,
          isDraft: true,
          // Strokes landing on a binned work (another screen still had it
          // open) fetch it back rather than vanishing into the bin.
          trashedAt: null,
          // Cleared means cleared: never leave the old picture pointing here.
          ...(imageBlobKey ? { imageBlobKey } : isEmptyDocument(args.document) ? { imageBlobKey: null } : {}),
          updatedAt: now,
        })
        .where(eq(schema.drawings.id, id));
      await rememberOpen(ctx, args.mode, id, false);
      // No query invalidation here: autosave fires after every stroke and must
      // stay a small, fast write. Lists poll on their own. saved_at is the
      // row's own updated_at, so the saving screen can tell its own write
      // apart from another screen's when the heartbeat brings the version.
      return { id, title: args.title, saved_at: now.toISOString(), rescued_document: rescued };
    },
  }),

  updateThumbnail: defineAction({
    description: "紧接着自动保存补一幅画的缩略图 PNG（空画布是空白图），只换图片、不动笔画数据，所以不会盖掉更新的一笔。",
    request: z.object({ id: z.number().int().positive(), pngBase64: z.string().min(100).max(8_000_000) }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row) return { ok: false };
      const key = await storePng(ctx, args.id, args.pngBase64);
      if (key) {
        const db = ctx.db<typeof schema>();
        await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, args.id));
      }
      return { ok: true };
    },
  }),

  keepInTempBeforeReset: defineAction({
    description: "「清空并恢复默认」确认后、初始化之前调用：把当前非空的涂画/像素2D/3D 整幅原样放进素材管理的系统临时文件夹（标题、图层/帧/场景、标签、收藏和撤销历史都跟着作品走，预览图用清空前这一张），保留期限从这一刻重新起算（临时文件夹默认 7 天，7 天后没移走才由每日清理自动删除；移进其他文件夹就按那个文件夹的期限走、自建默认永久，收藏永远豁免）。保存成功画板才另开空白新作品，所以旧内容不会被初始化马上删掉，继续画新的也还能在素材管理独立找回。",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["sketch", "pixel", "three"]),
      pngBase64: z.string().max(8_000_000).default(""),
    }),
    response: z.object({
      archived_id: z.number().nullable(),
      retention_days: z.number(),
      favorite: z.boolean(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || modeOf(row.document) !== args.mode) throw new Error("要保留的旧内容没找到，先不清空");
      const temp = await ensureTempFolder(ctx);
      // An empty board has nothing to keep; the board only calls this for
      // real content, and a stale call must not file a blank work away.
      if (isEmptyDocument(row.document)) {
        return { archived_id: null, retention_days: temp.retentionDays, favorite: row.favorite };
      }
      const imageBlobKey = args.pngBase64.length >= 100 ? await storePng(ctx, row.id, args.pngBase64) : null;
      await ctx.db<typeof schema>().update(schema.drawings).set({
        folderId: temp.id,
        trashedAt: null,
        // Cleanup counts a folder's retention from updated_at, so the
        // seven days start at the reset — old doodles last touched weeks
        // ago must not be deleted by tonight's cleanup.
        updatedAt: new Date(),
        ...(imageBlobKey ? { imageBlobKey } : {}),
      }).where(eq(schema.drawings.id, row.id));
      ctx.invalidateQueries();
      return { archived_id: row.id, retention_days: temp.retentionDays, favorite: row.favorite };
    },
  }),

  listDrawings: defineAction({
    description: "列出素材管理里全部作品（最近修改的在前，含自动保存的草稿），含类型（涂画/像素2D/像素3D/3D/AI图/照片/视频/音频）、所在文件夹、标签、收藏、尺寸和预览；trashed_at 不为空的是用户点了删除、正在临时文件夹这个垃圾桶里的（默认 7 天内能找回，之后每日清理才真删），Sunny 找被删掉的照片等也在这里认。",
    request: z.object({}),
    response: z.object({
      drawings: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          mode: z.string(),
          asset_type: z.string(),
          size: z.string(),
          origin: z.enum(["user", "sunny"]),
          source_id: z.number().nullable(),
          is_draft: z.boolean(),
          favorite: z.boolean(),
          folder_id: z.number().nullable(),
          tags: z.array(z.string()),
          trashed_at: z.string().nullable(),
          note: z.string().nullable(),
          imageUrl: z.string().nullable(),
          audio_url: z.string().nullable(),
          video: videoInfoSchema.nullable(),
          sent_at: z.string().nullable(),
          created_at: z.string(),
          updated_at: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.drawings)
        .orderBy(desc(schema.drawings.updatedAt))
        .limit(650);
      return {
        drawings: await Promise.all(
          rows.map(async (row) => ({
            id: row.id,
            title: row.title,
            mode: modeOf(row.document),
            asset_type: assetTypeOf(row.document),
            size: sizeOf(row.document),
            origin: row.origin,
            source_id: row.sourceId,
            is_draft: row.isDraft,
            favorite: row.favorite,
            folder_id: row.folderId,
            tags: tagsOf(row),
            trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
            note: row.note,
            imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
            audio_url: (audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey) ? await blobUrl(ctx, audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "") : null,
            video: await videoInfo(ctx, row),
            sent_at: row.sentAt ? row.sentAt.toISOString() : null,
            created_at: row.createdAt.toISOString(),
            updated_at: row.updatedAt.toISOString(),
          })),
        ),
      };
    },
  }),

  getDrawing: defineAction({
    description: "按 id 取出一幅画作的完整可还原数据（笔画/像素 document、格式说明、标题、时间、模式与尺寸），Sunny 靠它看懂并润色。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ drawing: fullDrawingSchema.nullable() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      return { drawing: row ? await fullDrawing(ctx, row) : null };
    },
  }),

  getLatestDrawing: defineAction({
    description: "取出画板上当前的最新画作（自动保存实时同步，含草稿、涂画图层与当前层、像素帧图层和 3D 场景，format 里写清图层结构和写回规则）；多台设备时以当前操控设备停的标签页为准（先 getDeviceControl 确认操控哪台，内容各台同一份）。用户一边画一边聊天、或在聊天里请 Sunny 润色时，Sunny 直接调用它看最新状态，不需要用户点发送。",
    request: z.object({ onlySent: z.boolean().default(false) }),
    response: z.object({ drawing: fullDrawingSchema.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.onlySent) {
        const [row] = await db
          .select()
          .from(schema.drawings)
          .where(and(isNotNull(schema.drawings.sentAt), isNull(schema.drawings.trashedAt)))
          .orderBy(desc(schema.drawings.sentAt))
          .limit(1);
        return { drawing: row ? await fullDrawing(ctx, row) : null };
      }
      const state = await boardRow(ctx);
      if (state) {
        // Each screen keeps its own tab, so the shared activeMode is only
        // whoever switched last. The control device's tab is the one
        // being discussed; the content itself is the cloud copy either way.
        const { devices, control } = await deviceControlState(ctx);
        const area = devices.find((d) => d.id === control.device_id)?.area;
        const mode: Mode = area === "sketch" || area === "pixel"
          ? area
          : area === "pixel3d" || area === "three"
            ? "three"
            : state.activeMode;
        const row = await drawingById(ctx, mode === "sketch" ? state.sketchId : mode === "pixel" ? state.pixelId : state.threeId);
        return { drawing: row && !row.trashedAt ? await fullDrawing(ctx, row) : null };
      }
      const [row] = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.updatedAt)).limit(1);
      return { drawing: row ? await fullDrawing(ctx, row) : null };
    },
  }),

  saveDrawing: defineAction({
    description: "正式保存用户的一幅画（新建或更新已有的一幅，去掉草稿标记），同时存一张 PNG 图片用于预览。",
    request: z.object({
      id: z.number().int().positive().nullable(),
      title: z.string().trim().min(1, "先给这幅画起个名字").max(60),
      document: z.string().min(2).max(4_000_000),
      pngBase64: z.string().max(8_000_000),
      baseUpdatedAt: z.string().nullable().optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string(), rescued_document: z.string().nullable() }),
    async handler(ctx, args) {
      const kind = modeOf(args.document);
      if (kind === "sketch" || kind === "pixel" || kind === "three") checkEditableDocument(args.document, kind);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      let id = args.id;
      let existing: Row | null = null;
      if (id != null) {
        existing = await drawingById(ctx, id);
        // Never overwrite Sunny's version in place; editing it saves a copy.
        if (!existing || existing.origin === "sunny") id = null;
      }
      if (id == null) {
        const [inserted] = await db
          .insert(schema.drawings)
          .values({ title: args.title, document: args.document, ...(await placeForNewWork(ctx, existing)), createdAt: now, updatedAt: now })
          .returning({ id: schema.drawings.id });
        if (!inserted) throw new Error("保存失败，请再试一次");
        id = inserted.id;
      }
      const rescued = existing && id === existing.id
        ? await rescueOverwritten(ctx, existing, args.baseUpdatedAt, args.document)
        : null;
      const imageBlobKey = await storePng(ctx, id, args.pngBase64);
      await db
        .update(schema.drawings)
        .set({
          title: args.title,
          document: args.document,
          isDraft: false,
          trashedAt: null,
          ...(imageBlobKey ? { imageBlobKey } : {}),
          updatedAt: now,
        })
        .where(eq(schema.drawings.id, id));
      const mode = modeOf(args.document);
      if (mode === "sketch" || mode === "pixel" || mode === "three") await rememberOpen(ctx, mode, id, true);
      ctx.invalidateQueries();
      return { id, title: args.title, saved_at: now.toISOString(), rescued_document: rescued };
    },
  }),


  savePolishedDrawing: defineAction({
    description: "Sunny 在聊天里被请来润色后，把改后版写回小卓画板（整幅新像素画/涂画/方块场景/参数模型优先用 savePixelArtCompact/saveSketchCompact/saveVoxelSceneCompact/saveModelCompact 一次传紧凑数据，不要逐格逐点逐方块逐网格数字写 document；这里适合保留帧图层结构、底图、已有网格的改动）：sourceId 填原画 id，必须给同种可编辑 document（涂画 layers+currentLayer，保留扩充尺寸和图层、只改指定层 / 像素当前 size+frames+cells / 3D 当前 space+voxels+objects+lines），可再附 PNG（pngBase64）；改后版留在原画的文件夹里，原画不动；内容各台设备自动同步，并在当前操控设备上显示（用户正停在画布区才自动打开；用户已在照片/AI/视频等其他区时不拽人，只在信息区提示已同步到对应区）（先用 getDeviceControl 确认操控的是哪台），其他台不被带去别的标签页。",
    request: z.object({
      sourceId: z.number().int().positive().nullable().optional(),
      title: z.string().trim().min(1).max(80),
      note: z.string().trim().max(500).optional(),
      document: z.string().min(2).max(4_000_000).nullable().optional(),
      pngBase64: z.string().max(12_000_000).nullable().optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      if (!args.document && !args.pngBase64) {
        throw new Error("改后版至少要给 document 或 pngBase64 其中一个");
      }
      const source = await drawingById(ctx, args.sourceId ?? null);
      const kind = source ? modeOf(source.document) : "";
      let document = args.document;
      if (source && (kind === "sketch" || kind === "pixel" || kind === "three")) {
        if (!document) throw new Error("要显示在画板上，必须给同种可编辑 document，不能只给图片");
        // A write-back that forgets the room keeps the source's room,
        // before validation: an expanded canvas or 3D space must never
        // shrink back to the default, and blocks standing in the expanded
        // part must not be refused for being outside 32×32×32.
        try {
          const next = JSON.parse(document) as Record<string, unknown>;
          const before = JSON.parse(source.document) as Record<string, unknown>;
          if (kind === "sketch") {
            const defaults: Record<string, number> = { width: 900, height: 1500, originX: 0, originY: 0 };
            Object.keys(defaults).forEach((key) => {
              if (next[key] === undefined) next[key] = before[key] ?? defaults[key];
            });
            if (Array.isArray(next.layers) && Array.isArray(before.layers)) {
              next.layers.forEach((raw) => {
                if (!raw || typeof raw !== "object") return;
                const layer = raw as { id?: unknown; image?: Record<string, unknown> | null };
                if (!layer.image || typeof layer.image !== "object") return;
                const old = (before.layers as unknown[]).find((candidate) => {
                  if (!candidate || typeof candidate !== "object") return false;
                  const c = candidate as { id?: unknown; image?: { drawingId?: unknown } | null };
                  return c.id === layer.id || (c.image && c.image.drawingId === layer.image?.drawingId);
                }) as { image?: Record<string, unknown> | null } | undefined;
                if (old?.image) {
                  ["x", "y", "width", "height"].forEach((key) => {
                    if (layer.image && layer.image[key] === undefined && old.image?.[key] !== undefined) layer.image[key] = old.image[key];
                  });
                }
              });
            }
          }
          if (kind === "three" && next.space === undefined) {
            next.space = spaceOf(before.space) ?? { width: 32, depth: 32, height: 32 };
          }
          document = JSON.stringify(next);
        } catch { /* checkEditableDocument below gives the JSON error */ }
        checkEditableDocument(document, kind);
      }
      // A 3D writeback that forgets the 联动 fields keeps the user's switch
      // and block origin from the source, instead of silently resetting them.
      if (document && source && kind === "sketch") {
        const next = JSON.parse(document) as Record<string, unknown>;
        const before = JSON.parse(source.document) as Record<string, unknown>;
        // A layered drawing can never be flattened by a write-back that
        // forgot the layers; Sunny gets a clear error and can retry.
        if (Array.isArray(before.layers) && before.layers.length && !Array.isArray(next.layers)) {
          throw new Error("原画有图层，写回必须保留 layers 和 currentLayer，只改用户指定的那一层（没指定就只改当前层），不能只给顶层 shapes");
        }
        // A write-back that forgot a 照片联动 / AI联动 mark keeps the slot
        // it was in, instead of the next linked picture piling up a layer.
        if (Array.isArray(next.layers) && Array.isArray(before.layers)) {
          for (const mark of ["photoLink", "aiLink"] as const) {
            const slots = new Set((before.layers as unknown[]).flatMap((raw) => {
              const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
              return l[mark] === true && typeof l.id === "string" ? [l.id] : [];
            }));
            next.layers.forEach((raw) => {
              if (!raw || typeof raw !== "object") return;
              const l = raw as Record<string, unknown>;
              if (typeof l.id === "string" && slots.has(l.id) && l.image && l[mark] === undefined) l[mark] = true;
            });
          }
        }
        if (Array.isArray(next.layers)) syncSketchCompat(next);
        else if (next.background === undefined && before.background) next.background = before.background;
        document = JSON.stringify(next);
      }
      if (document && source && kind === "three") {
        try {
          const next = JSON.parse(document) as Record<string, unknown>;
          const before = JSON.parse(source.document) as Record<string, unknown>;
          if (typeof next.syncViews !== "boolean") next.syncViews = before.syncViews !== false;
          if (typeof next.voxelsFromModel !== "boolean") next.voxelsFromModel = before.voxelsFromModel === true;
          document = JSON.stringify(next);
        } catch { /* checkEditableDocument already proved it parses */ }
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db
        .insert(schema.drawings)
        .values({
          title: args.title,
          document: document ?? JSON.stringify({ kind: "image", sourceId: args.sourceId ?? null }),
          origin: "sunny",
          sourceId: args.sourceId ?? null,
          ...(await placeForNewWork(ctx, source)),
          note: args.note || null,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("写回失败");
      if (args.pngBase64) {
        const key = await storePng(ctx, inserted.id, args.pngBase64);
        if (key) {
          await db.update(schema.drawings).set({ imageBlobKey: key }).where(eq(schema.drawings.id, inserted.id));
        }
      }
      if (kind === "sketch" || kind === "pixel" || kind === "three") {
        await rememberOpen(ctx, kind, inserted.id, true);
      }
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  savePixelArtCompact: defineAction({
    description: "Sunny 把一整幅像素2D一次传进画板（整幅新像素画用这个，不要再把 1024 格颜色逐个写进 savePolishedDrawing 的 document，那样慢还容易超输出限失败）：只传 title、size（如 32，16..192）、palette（单字符到 #rrggbb 的映射，如 {\"G\":\"#3aa655\",\"K\":\"#222222\"}）和 rows（size 行字符串、每行 size 个字符，字符按 palette 上色，'.' 和 palette 里没定义的字符是透明；rows 也可以是一个带换行的整字符串）。32×32 整幅只有约 1KB，服务端展开成完整像素 document（一帧一层，顶层 cells 与图层一致）。例：size:16, palette:{\"G\":\"#3aa655\"}, rows:[\"................\",\".....GGGG.......\", …共 16 行、每行 16 字符]。sourceId 可选（像素2D原画 id）：给了新版留在原画文件夹、原画不动；不给进临时文件夹。各设备同步，在当前操控设备显示像素2D（用户正停在画布区才自动打开；用户已在照片/AI/视频等其他区时不拽人，只在信息区提示已同步到对应区）。改已有多帧多图层像素画的某一帧某一层，仍用 savePolishedDrawing 保留帧和图层结构。",
    request: z.object({
      title: z.string().trim().min(1, "先给这幅像素画起个名字").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      size: z.number().int("size 须是整数格数，如 32").min(16, "size 最小 16 格").max(192, "size 最大 192 格"),
      palette: pixelPaletteSchema,
      rows: pixelRowsSchema,
    }),
    response: z.object({ id: z.number(), size: z.number(), painted_cells: z.number() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "pixel", "像素2D");
      const { cells, painted } = expandPixelArt(args.size, args.palette, args.rows);
      const document = pixelDocument(args.size, cells);
      checkEditableDocument(document, "pixel");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "pixel",
        note: args.note || `整幅像素画一次传进来：${args.size}×${args.size} 格，${painted} 格有颜色。`,
      });
      return { id, size: args.size, painted_cells: painted };
    },
  }),

  saveSketchCompact: defineAction({
    description: "Sunny 把一整幅涂画一次传进画板（整幅新涂画用这个，不要把每条线的 pts 点列逐个写进 savePolishedDrawing 的 document）：shapes 是紧凑形状数组，坐标写 [x,y]（默认画纸 900×1500，左上 0,0）。path 用 SVG 路径子集字符串、服务端采样曲线：{t:\"path\",d:\"M 450 300 C 350 150 550 150 450 300 Z\",color:\"#e4572e\",w:8,fill:true}（M L H V C S Q T Z，大小写绝对/相对都行，fill 是填满闭合形状）；还有 points 点列 {t:\"points\",pts:[[x,y],…],color,w,fill,closed}、line/arrow/rect/ellipse {t,a:[x,y],b:[x,y],color,w,fill}、circle {t:\"circle\",at:[x,y],r,color,w,fill}、curve {t:\"curve\",a,c,b,color,w}、text {t:\"text\",at:[x,y],text,size,color}、eraser {t:\"eraser\",d,w}。mode:whole 整幅新画一层（不传 sourceId 时默认）；有 sourceId 时默认 append 把 shapes 加到原画当前层（layerId 可指定层），replaceLayer 只换那一层的笔画，其他图层、底图、画纸尺寸原样保留；whole 则整幅换成一层。width/height/originX/originY 可选，默认跟原画（无原画 900×1500、0,0）。新版、原画不动、留在原画文件夹（无 sourceId 进临时文件夹）、各设备同步、操控设备显示涂画（用户正停在画布区才自动打开，已在其他区不拽人、只提示已同步）。抓取、改底图层这类要保留图层细节的，仍用 savePolishedDrawing。",
    request: z.object({
      title: z.string().trim().min(1, "先给这幅画起个名字").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      mode: z.enum(["whole", "append", "replaceLayer"]).optional(),
      layerId: z.string().max(64).optional(),
      layerName: z.string().trim().min(1).max(24).optional(),
      width: z.number().int().optional(),
      height: z.number().int().optional(),
      originX: z.number().int().optional(),
      originY: z.number().int().optional(),
      shapes: z.array(compactShapeSchema).min(1, "shapes 至少给一项").max(1000),
    }),
    response: z.object({ id: z.number(), shapes: z.number(), mode: z.string() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "sketch", "涂画");
      const mode = args.mode ?? (source ? "append" : "whole");
      if (mode !== "whole" && !source) {
        throw new Error(`mode=${mode} 要传 sourceId（涂画原画 id）；整幅新画用 mode=whole 或不传 mode`);
      }
      const dims = (base: { width: number; height: number; originX: number; originY: number }) => {
        const width = args.width ?? base.width;
        const height = args.height ?? base.height;
        const originX = args.originX ?? base.originX;
        const originY = args.originY ?? base.originY;
        if (!isIntIn(width, 300, 2700) || !isIntIn(height, 300, 3300) || !isIntIn(originX, -2000, 2000) || !isIntIn(originY, -2000, 2000)) {
          throw new Error("画纸 width 须 300..2700、height 须 300..3300、originX/originY 须 -2000..2000（默认 900×1500、0,0）");
        }
        return { width, height, originX, originY };
      };
      let doc: Record<string, unknown>;
      let expanded: Record<string, unknown>[];
      if (mode === "whole") {
        expanded = expandSketchShapes(args.shapes, 1);
        const layer = {
          id: layerUid(), name: args.layerName ?? "图层 1", visible: true, opacity: 1,
          shapes: expanded, image: null,
        };
        doc = {
          kind: "sketch", ...dims({ width: 900, height: 1500, originX: 0, originY: 0 }),
          layers: [layer], currentLayer: layer.id, shapes: [], background: null,
        };
      } else {
        const base = source ? sketchDocOf(source) : null;
        if (!base) throw new Error("原画读不出来，没法往它的图层里加；换 mode=whole 整幅写回，或先 getLatestDrawing 看原画");
        const target = args.layerId
          ? base.layers.find((l) => l.id === args.layerId)
          : base.layers.find((l) => l.id === base.currentLayer) ?? base.layers[base.layers.length - 1];
        if (!target) {
          throw new Error(`layerId「${args.layerId}」不在原画图层里（现有：${base.layers.map((l) => `${l.name}=${l.id}`).join("、")}）`);
        }
        const maxSeq = Math.max(0, ...base.layers.flatMap((l) =>
          (Array.isArray(l.shapes) ? l.shapes : []).map((s) =>
            s && typeof s === "object" && typeof (s as { seq?: unknown }).seq === "number"
              ? (s as { seq: number }).seq : 0)));
        expanded = expandSketchShapes(args.shapes, maxSeq + 1);
        target.shapes = mode === "append"
          ? [...(Array.isArray(target.shapes) ? target.shapes : []), ...expanded]
          : expanded;
        doc = { ...base, ...dims(base), currentLayer: target.id };
      }
      syncSketchCompat(doc);
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "sketch");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "sketch",
        note: args.note || `整幅涂画一次传进来：${expanded.length} 个形状（${mode === "whole" ? "整幅新画" : mode === "append" ? "加到原画一层" : "换掉原画一层"}）。`,
      });
      return { id, shapes: expanded.length, mode };
    },
  }),

  saveVoxelSceneCompact: defineAction({
    description: "Sunny 把一整个像素3D方块场景一次传进画板（整场景用这个，不要把 voxels 逐个方块写进 savePolishedDrawing 的 document）：三种紧凑写法可混用，后写的盖先写的同一格。fills 范围填充：{x:[-8,7],y:[0,0],z:[-8,7],block:\"grass\"} 一项就是一整片地板（x/y/z 是含两端的范围、单数就是一格，hollow:true 只留外壳省方块，erase:true 是挖掉，color:\"#rrggbb\" 纯色或 block 方块类型 grass/dirt/stone/log/planks/leaves/sand/brick/glass/snow/gold/diamond）。layers 按层字符图：palette 单字符到颜色或方块名（如 {\"G\":\"grass\",\"W\":\"#f2f2f2\"}），layers:[{y:1,rows:[\"..GG..\",\"GGGGGG\"],x0:-3,z0:-1}]，rows 每行沿 x、行序沿 z，'.'/空格/palette 没定义的字符是空，x0/z0 不传从空间左后角起。voxels 稀疏单块：[[x,y,z,\"#rrggbb\"或\"grass\"],…]。坐标 x -width/2..width/2-1、z 同理、y 0 向上，默认空间 32×32×32、space 可传 {width,depth,height} 扩（长宽偶数、最大 128）。mode:replace 整场景方块换成这次的（默认），add 加到原场景上（同格覆盖）；objects/lines 不传保留原场景的，传了就换。联动按原规矩：syncViews 开着就标 syncPending:\"smooth\"，切到 3D 时平滑版按新方块重算；关着只改像素3D，3D 的 model/smooth 原样不动。最多 6000 个方块。新版、原场景不动、留在原文件夹（无 sourceId 进临时文件夹）、各设备同步、操控设备显示像素3D（用户正停在画布区才自动打开，已在其他区不拽人、只提示已同步）。",
    request: z.object({
      title: z.string().trim().min(1, "先给这个场景起个名字").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      mode: z.enum(["replace", "add"]).optional(),
      space: z.object({
        width: z.number().int(), depth: z.number().int(), height: z.number().int(),
      }).optional(),
      palette: voxelPaletteSchema.optional(),
      fills: z.array(voxelFillSchema).max(2000).optional(),
      layers: z.array(voxelLayerSchema).max(256).optional(),
      voxels: z.array(voxelTupleSchema).max(6000).optional(),
      objects: z.array(z.object({
        id: z.string().max(64).optional(),
        type: z.enum(["box", "sphere", "cylinder"]),
        x: z.number(), y: z.number(), z: z.number(),
        scale: z.number().positive().max(20).optional(),
        color: z.string().max(20),
      })).max(40).optional(),
      lines: z.array(z.object({
        id: z.string().max(64).optional(),
        color: z.string().max(20),
        height: z.number().min(0).max(128).optional(),
        points: z.array(z.union([
          z.tuple([z.number(), z.number()]),
          z.object({ x: z.number(), z: z.number() }),
        ])).min(2).max(500),
      })).max(40).optional(),
    }),
    response: z.object({ id: z.number(), voxels: z.number(), mode: z.string() }),
    async handler(ctx, args) {
      if (!args.fills?.length && !args.layers?.length && !args.voxels?.length) {
        throw new Error("fills、layers、voxels 至少给一种：fills 范围填充、layers 按层字符图、voxels 稀疏单块");
      }
      const source = await compactSource(ctx, args.sourceId, "three", "像素3D/3D 场景");
      const base = threeBaseDoc(source);
      const space = args.space ? spaceOf(args.space) : spaceOf(base.space);
      if (!space) {
        throw new Error("space 须为 {width,depth,height}：默认 32×32×32，长宽为 32..128 的偶数、高 32..128");
      }
      const mode = args.mode ?? "replace";
      const baseCells = new Map<string, CompactVoxel>();
      if (mode === "add" && Array.isArray(base.voxels)) {
        for (const raw of base.voxels) {
          const v = raw as Partial<CompactVoxel> | null;
          if (v && Number.isInteger(v.x) && Number.isInteger(v.y) && Number.isInteger(v.z) && typeof v.color === "string") {
            baseCells.set(`${v.x},${v.y},${v.z}`, v as CompactVoxel);
          }
        }
      }
      const cells = expandVoxels({
        space, palette: args.palette, fills: args.fills,
        layers: args.layers, voxels: args.voxels, base: baseCells,
      });
      const syncViews = base.syncViews !== false;
      const doc: Record<string, unknown> = {
        ...base,
        kind: "three",
        space,
        voxels: [...cells.values()],
        objects: args.objects
          ? args.objects.map((o) => ({ id: o.id ?? layerUid(), type: o.type, x: o.x, y: o.y, z: o.z, scale: o.scale ?? 1, color: o.color }))
          : Array.isArray(base.objects) ? base.objects : [],
        lines: args.lines
          ? args.lines.map((l) => ({
              id: l.id ?? layerUid(), color: l.color, height: l.height ?? 1,
              points: l.points.map((p) => Array.isArray(p) ? { x: p[0], z: p[1] } : p),
            }))
          : Array.isArray(base.lines) ? base.lines : [],
        view: "voxel",
        syncViews,
        // Linked: the smooth side is now stale and recomputes from the
        // new blocks when 3D is opened. Unlinked: only the voxel side
        // changed, model/smooth and any pending mark stay as they were.
        syncPending: syncViews ? "smooth" : (base.syncPending ?? null),
        voxelsFromModel: false,
      };
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "three");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "three",
        note: args.note || `整个方块场景一次传进来：${cells.size} 个方块（${mode === "add" ? "加到原场景" : "整场景"}）。`,
      });
      return { id, voxels: cells.size, mode };
    },
  }),

  saveModelCompact: defineAction({
    description: "Sunny 把一个 3D 平滑模型一次传进画板（参数化模型用这个，不要把 mesh 的 positions/indices 逐个数字写进 savePolishedDrawing 的 document）：primitives 每项是一个零件，服务端展开成带逐顶点颜色的网格。{type:\"box\"|\"sphere\"|\"cylinder\"|\"cone\",at:[x,y,z]零件中心,size:[长,高,宽]（球/圆柱/圆锥的长宽是直径）,color:\"#rrggbb\",rotX/rotY/rotZ 度数可选,segments 圆的细分数可选默认 24}。例一只鸭子：身体 {type:\"sphere\",at:[0,3,0],size:[7,5,9],color:\"#ffd23e\"}、头 {type:\"sphere\",at:[0,6.5,3.5],size:[4.5,4.5,4.5],color:\"#ffd23e\"}、嘴 {type:\"box\",at:[0,6,6.2],size:[3,1,2],color:\"#f08c1e\"}、眼睛两颗小球。坐标和方块同一空间（默认 32×32×32，x/z -16..15、y 0 向上，1 格=1 个方块），模型最低点落在它该在的高度。name 是模型名（不传用 title）。原场景的 voxels/objects/lines/space 保留，联动开着且方块本来就是从模型体素化来的（或还没有方块）时标 syncPending:\"voxels\"，切到像素3D按新模型重新体素化；自己搭的方块绝不被模型覆盖，联动关着两边各改各的。新版、原场景不动、留在原文件夹（无 sourceId 进临时文件夹）、各设备同步、操控设备在 3D 显示模型（用户正停在画布区才自动打开，已在其他区不拽人、只提示已同步）。导入的 STL、耳机支架这类已有网格仍用 savePolishedDrawing 写回。",
    request: z.object({
      title: z.string().trim().min(1, "先给这个模型起个名字").max(80),
      sourceId: z.number().int().positive().nullable().optional(),
      note: z.string().trim().max(500).optional(),
      name: z.string().trim().min(1).max(60).optional(),
      space: z.object({
        width: z.number().int(), depth: z.number().int(), height: z.number().int(),
      }).optional(),
      primitives: z.array(primitiveSchema).min(1, "primitives 至少给一个零件").max(300),
    }),
    response: z.object({ id: z.number(), vertices: z.number(), triangles: z.number() }),
    async handler(ctx, args) {
      const source = await compactSource(ctx, args.sourceId, "three", "像素3D/3D 场景");
      const base = threeBaseDoc(source);
      const space = args.space ? spaceOf(args.space) : spaceOf(base.space);
      if (!space) {
        throw new Error("space 须为 {width,depth,height}：默认 32×32×32，长宽为 32..128 的偶数、高 32..128");
      }
      const built = buildPrimitiveMesh(args.primitives);
      const syncViews = base.syncViews !== false;
      const voxels = Array.isArray(base.voxels) ? base.voxels : [];
      const doc: Record<string, unknown> = {
        ...base,
        kind: "three",
        space,
        voxels,
        objects: Array.isArray(base.objects) ? base.objects : [],
        lines: Array.isArray(base.lines) ? base.lines : [],
        view: "model",
        model: {
          kind: "mesh",
          name: args.name ?? args.title,
          mesh: built.mesh,
          x: 0, y: Math.max(0, Math.round(built.minY * 1000) / 1000), z: 0,
          scale: 1, rotY: 0, tilt: false,
          color: args.primitives[0]?.color.toLowerCase() ?? "#888888",
        },
        syncViews,
        syncPending: syncViews && (base.voxelsFromModel === true || !voxels.length)
          ? "voxels"
          : (base.syncPending ?? null),
        voxelsFromModel: base.voxelsFromModel === true,
      };
      const document = JSON.stringify(doc);
      checkEditableDocument(document, "three");
      const id = await saveCompactVersion(ctx, {
        title: args.title, source, document, mode: "three",
        note: args.note || `参数化模型一次传进来：${args.primitives.length} 个零件，展开成 ${built.triangles} 个三角面。`,
      });
      return { id, vertices: built.vertices, triangles: built.triangles };
    },
  }),

  addBlockWorldScene: defineAction({
    description: "Sunny 往像素3D当前场景加一整个方块世界：城堡（塔楼、城门、旗帜）、两边雪山和矿洞、瀑布河流小桥、史蒂夫/村民/苦力怕/僵尸/骷髅/末影人分开站、猪羊牛鸡、箱子工作台熔炉 TNT 床和农场，约两千多个方块（空心墙体，手机流畅）。先实时读当前场景：已有的方块原样保留不覆盖，联动关掉（syncViews:false），只改像素3D，3D 那边的 model/smooth/objects/lines 原样不动；写回成 Sunny 新版本自动显示，原场景不动，撤销能回到加之前。已经加过就不再重复加。",
    request: z.object({}),
    response: z.object({ id: z.number(), added: z.number(), total: z.number(), already: z.boolean() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const board = await ensureBoard(ctx, "three");
      let source = await drawingById(ctx, board.threeId);
      if (!source || modeOf(source.document) !== "three") {
        const now = new Date();
        const [made] = await db.insert(schema.drawings).values({
          title: "像素3D",
          document: JSON.stringify({ kind: "three", space: { width: 32, depth: 32, height: 32 }, voxels: [], objects: [], lines: [], view: "voxel", model: null, smooth: null, syncViews: false, syncPending: null, voxelsFromModel: false }),
          isDraft: true, ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        source = made ? await drawingById(ctx, made.id) : null;
      }
      if (!source) throw new Error("像素3D当前场景没找到");
      const before = JSON.parse(source.document) as Record<string, unknown>;
      const existing = (Array.isArray(before.voxels) ? before.voxels : []).filter(
        (v): v is { x: number; y: number; z: number } =>
          Boolean(v) && typeof v === "object" && ["x", "y", "z"].every((k) => typeof (v as Record<string, unknown>)[k] === "number"),
      );
      if (before.blockWorldScene === "v1") {
        return { id: source.id, added: 0, total: existing.length, already: true };
      }
      // What is already standing keeps its blocks; the scene fills in around it.
      const occupied = new Set(existing.map((v) => `${v.x},${v.y},${v.z}`));
      const added = buildBlockWorldScene().filter((v) => !occupied.has(`${v.x},${v.y},${v.z}`));
      if (existing.length + added.length > 6000) {
        throw new Error(`当前场景已有 ${existing.length} 个方块，再加整个方块世界会超过 6000 个上限，手机也会卡；先清掉一些或新建一个场景再加`);
      }
      // Only the 像素3D side changes: 联动 off, no pending catch-up that could
      // later recompute the 3D side, and model/smooth/objects/lines are the
      // source's own, byte for byte through the spread.
      const next = {
        ...before,
        kind: "three",
        // An expanded room stays expanded; the world itself stands where it always did.
        space: spaceOf(before.space) ?? { width: 32, depth: 32, height: 32 },
        voxels: [...existing, ...added],
        objects: Array.isArray(before.objects) ? before.objects : [],
        lines: Array.isArray(before.lines) ? before.lines : [],
        view: "voxel",
        syncViews: false,
        syncPending: null,
        voxelsFromModel: false,
        blockWorldScene: "v1",
      };
      const document = JSON.stringify(next);
      checkEditableDocument(document, "three");
      const now = new Date();
      const [inserted] = await db.insert(schema.drawings).values({
        title: "方块世界·城堡山水和生物",
        document,
        origin: "sunny",
        sourceId: source.id,
        ...(await placeForNewWork(ctx, source)),
        note: `像素3D加了城堡、雪山、瀑布河流小桥，史蒂夫、村民、苦力怕、僵尸、骷髅、末影人和猪羊牛鸡，还有箱子、工作台、熔炉、TNT、床和农场，一共 ${existing.length + added.length} 个方块。联动已关，只改了像素3D，3D 那边原样没动；点撤销能回到加之前。`,
        createdAt: now,
        updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("方块世界没存上");
      await storeUndoHistory(ctx, inserted.id, trimHistory([source.document], []));
      await rememberOpen(ctx, "three", inserted.id, true);
      // Frame the whole scene on the next open, keeping every other setting.
      try {
        const settings = JSON.parse((await boardRow(ctx))?.settings || "{}") as Record<string, unknown>;
        settings.camera = { yaw: 0.55, pitch: 0.5, distance: 60 };
        await patchBoard(ctx, { settings: JSON.stringify(settings) });
      } catch { /* the scene is saved either way; the camera is a convenience */ }
      ctx.invalidateQueries();
      return { id: inserted.id, added: added.length, total: existing.length + added.length, already: false };
    },
  }),

  renameDrawing: defineAction({
    description: "给「素材管理」里的一个作品改名。",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "名字不能为空").max(60),
    }),
    response: z.object({ id: z.number(), title: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.update(schema.drawings).set({ title: args.title }).where(eq(schema.drawings.id, args.id));
      ctx.invalidateQueries();
      return { id: args.id, title: args.title };
    },
  }),

  listFolders: defineAction({
    description: "列出素材管理的全部文件夹：系统自带的临时文件夹（看得见，默认 7 天）、与涂画/像素2D/3D/像素3D/AI图/照片区/视频区/音频区/实时视频区九个标签区一一对应的系统默认文件夹（kind=default，area 标明区，默认永久），和用户自建的多级文件夹（默认永久），每个带上级文件夹和保留期限属性（retention_days，0 是永久）。",
    request: z.object({}),
    response: z.object({ folders: z.array(folderSchema) }),
    async handler(ctx) {
      await ensureTempFolder(ctx);
      await ensureDefaultFolders(ctx);
      return { folders: (await allFolders(ctx)).map(folderSummary) };
    },
  }),

  createFolder: defineAction({
    description: "在素材管理新建文件夹：parentId 为空是项目总文件夹（如游戏名），填了就是它下面的子文件夹，可多级嵌套；withExamples 时同时建角色/物品/怪物/场景四个示例子文件夹。用户自建的文件夹默认永久保存。",
    request: z.object({
      name: z.string().trim().min(1, "先给文件夹起个名字").max(40),
      parentId: z.number().int().positive().nullable(),
      withExamples: z.boolean().default(false),
    }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await ensureTempFolder(ctx);
      await ensureDefaultFolders(ctx);
      const folders = await allFolders(ctx);
      const parent = args.parentId == null ? null : folders.find((f) => f.id === args.parentId) ?? null;
      if (args.parentId != null && !parent) throw new Error("上级文件夹没找到");
      if (parent?.kind === "temp") throw new Error("临时文件夹下面不建子文件夹，默认文件夹和自建文件夹里可以随便建");
      let depth = 0;
      for (let at = parent; at; at = folders.find((f) => f.id === at?.parentId) ?? null) depth += 1;
      if (depth >= 12) throw new Error("已经嵌套很深了，先整理一下再建");
      if (folders.some((f) => f.parentId === args.parentId && f.name === args.name)) {
        throw new Error("这一级已经有同名文件夹了，换个名字吧");
      }
      const now = new Date();
      const [inserted] = await db
        .insert(schema.folders)
        .values({ name: args.name, parentId: args.parentId, kind: "project", retentionDays: 0, createdAt: now, updatedAt: now })
        .returning();
      if (!inserted) throw new Error("文件夹没建上，请再试一次");
      if (args.withExamples) {
        for (const name of ["角色", "物品", "怪物", "场景"]) {
          await db.insert(schema.folders).values({
            name, parentId: inserted.id, kind: "project", retentionDays: 0, createdAt: now, updatedAt: now,
          });
        }
      }
      ctx.invalidateQueries();
      return { folder: folderSummary(inserted) };
    },
  }),

  renameFolder: defineAction({
    description: "给素材管理的一个用户文件夹改名（系统临时文件夹和九个默认文件夹不改名）。",
    request: z.object({ id: z.number().int().positive(), name: z.string().trim().min(1, "名字不能为空").max(40) }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("这个文件夹没找到");
      if (folder.kind !== "project") throw new Error(folder.kind === "temp" ? "临时文件夹是系统自带的，名字不改" : "默认文件夹和标签区对应，名字不改");
      const folders = await allFolders(ctx);
      if (folders.some((f) => f.id !== folder.id && f.parentId === folder.parentId && f.name === args.name)) {
        throw new Error("这一级已经有同名文件夹了，换个名字吧");
      }
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ name: args.name, updatedAt: new Date() }).where(eq(schema.folders.id, args.id));
      ctx.invalidateQueries();
      return { folder: folderSummary({ ...folder, name: args.name }) };
    },
  }),

  setFolderRetention: defineAction({
    description: "设置某个文件夹的保留期限属性：days 为 0 是永久保存，正数是里面没收藏的作品超过这么多天没改就自动删除（临时文件夹默认 7 天，用户自建默认永久，可改成 7 天/30 天/永久等；九个默认文件夹永久保存、不自动删除，收藏永远豁免）。",
    request: z.object({ id: z.number().int().positive(), days: z.number().int().min(0).max(3650) }),
    response: z.object({ folder: folderSchema }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("这个文件夹没找到");
      if (folder.kind === "default") throw new Error("默认文件夹永久保存，不自动删除");
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ retentionDays: args.days, updatedAt: new Date() }).where(eq(schema.folders.id, args.id));
      if (folder.kind === "temp") await patchBoard(ctx, { retentionDays: args.days });
      ctx.invalidateQueries();
      return { folder: folderSummary({ ...folder, retentionDays: args.days }) };
    },
  }),

  deleteFolder: defineAction({
    description: "删掉素材管理的一个用户文件夹本身：里面的作品和子文件夹移到上一级（没有上一级就到未分类），作品不丢；系统临时文件夹和九个默认文件夹不删。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) return { ok: false };
      if (folder.kind !== "project") throw new Error(folder.kind === "temp" ? "临时文件夹是系统自带的，不能删" : "默认文件夹和标签区对应，不能删");
      const db = ctx.db<typeof schema>();
      await db.update(schema.folders).set({ parentId: folder.parentId, updatedAt: new Date() })
        .where(eq(schema.folders.parentId, folder.id));
      await db.update(schema.drawings).set({ folderId: folder.parentId })
        .where(eq(schema.drawings.folderId, folder.id));
      await db.delete(schema.folders).where(eq(schema.folders.id, folder.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  moveDrawings: defineAction({
    description: "把一个或多个作品移动到任意层级的文件夹（folderId 为空是未分类；移进默认或自建文件夹就按那个文件夹的保留期限走，默认永久，移回临时文件夹则按临时期限）。垃圾桶里已删除的作品提到临时文件夹以外的任何地方，就是找回了，不再按删除期限自动删；按区一键归到九个默认文件夹用 moveDrawingsToDefaultFolders。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
    }),
    response: z.object({ moved: z.array(z.number()) }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("要移去的文件夹没找到");
      const temp = await ensureTempFolder(ctx);
      const db = ctx.db<typeof schema>();
      const moved: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        // Lifting a deleted work out of the 临时文件夹 bin into any other
        // folder (or 未分类) is exactly how it is kept: the deletion mark
        // goes, and the new folder's retention counts from now, so an old
        // work cannot land in a 30-day folder already expired.
        const retrieved = Boolean(row.trashedAt) && args.folderId !== temp.id;
        await db.update(schema.drawings).set({
          folderId: args.folderId,
          ...(retrieved ? { trashedAt: null, updatedAt: new Date() } : {}),
        }).where(eq(schema.drawings.id, id));
        moved.push(id);
      }
      ctx.invalidateQueries();
      return { moved };
    },
  }),

  moveDrawingsToDefaultFolders: defineAction({
    description: "把用户勾选的内容按各自现在的标签区，分别转移到对应的系统默认文件夹：涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区（3D 场景按现在显示平滑 3D 还是像素3D；音色包是一个文件、属于音频区，进音频区下面的「音色」子文件夹）；默认文件夹默认永久，已删除的转出去就是找回，没勾选的不动。临时文件夹里的音色包也这样一键转回音频区的音色子文件夹。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(5000),
    }),
    response: z.object({
      moved: z.array(z.object({
        id: z.number(), folder_id: z.number(), folder_name: z.string(), area: z.string(),
      })),
      skipped_ids: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const defaults = await ensureDefaultFolders(ctx);
      const byArea = new Map(defaults.flatMap((f) => f.area ? [[f.area, f] as const] : []));
      const db = ctx.db<typeof schema>();
      const moved: { id: number; folder_id: number; folder_name: string; area: string }[] = [];
      const skipped: number[] = [];
      for (const id of [...new Set(args.ids)]) {
        const row = await drawingById(ctx, id);
        const area = row ? assetTypeOf(row.document) : "";
        // A 音色包 that ended up in the 临时文件夹 (deleted, then fetched
        // back, say) files into 音频区/音色, not loose among the sounds.
        const folder = row && voicePackDoc(row) ? await ensureVoicePackFolder(ctx) : byArea.get(area);
        if (!row || !folder) {
          skipped.push(id);
          continue;
        }
        await db.update(schema.drawings).set({
          folderId: folder.id,
          ...(row.trashedAt ? { trashedAt: null, updatedAt: new Date() } : {}),
        }).where(eq(schema.drawings.id, id));
        moved.push({ id, folder_id: folder.id, folder_name: folder.name, area });
      }
      ctx.invalidateQueries();
      return { moved, skipped_ids: skipped };
    },
  }),

  previewTransferDrawings: defineAction({
    description: "素材管理勾选作品复制/移动之前先看目的地：逐个报 ready（可以直接放）、conflict（目的地已经有同名文件，界面逐个弹窗问是否替换，并带「后面遇到重名的也这样处理」的勾选）或 skip（已经在这个文件夹、还在生成等，带原因）。同名按作品名字算、不分类型，垃圾桶里已删除的不算重名，这一批里两个同名的也算；复制到自己所在的文件夹会起「副本」名。只预览，什么都不动；用户选完再用 transferDrawings 执行。",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
    }),
    response: z.object({
      items: z.array(z.object({
        id: z.number(), title: z.string(), target_title: z.string(),
        status: z.enum(["ready", "conflict", "skip"]),
        conflict_count: z.number(), reason: z.string(),
      })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("要放去的文件夹没找到");
      return {
        items: await planTransfer(ctx, args.operation, args.ids, args.folderId),
        retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),

  transferDrawings: defineAction({
    description: "执行素材管理勾选作品的复制或移动到选定的文件夹（folderId 为空是未分类）：复制是整份独立副本（内容、图片/视频/音频文件、标签、收藏、撤销历史都跟着，改副本不动原件），移动和复制的重名规矩一样——decisions 里每个重名的选 replace（目的地同名的旧文件先进临时文件夹垃圾桶、默认 7 天内能找回，再放新的）或 skip（不替换，这个不动），没给决定的重名一律不动。垃圾桶里已删除的移动/复制出去就是找回。Sunny 在聊天里被请来复制/移动时也先 previewTransferDrawings，有重名先问用户是否替换，不要自己决定。",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      ids: z.array(z.number().int().positive()).min(1).max(5000),
      folderId: z.number().int().positive().nullable(),
      decisions: z.array(z.object({
        id: z.number().int().positive(),
        action: z.enum(["replace", "skip"]),
      })).max(5000).default([]),
    }),
    response: z.object({
      done: z.array(z.object({ id: z.number(), new_id: z.number().nullable(), title: z.string() })),
      replaced_ids: z.array(z.number()),
      skipped: z.array(z.object({ id: z.number(), title: z.string(), reason: z.string() })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      if (args.folderId != null && !(await folderById(ctx, args.folderId))) throw new Error("要放去的文件夹没找到");
      const temp = await ensureTempFolder(ctx);
      const db = ctx.db<typeof schema>();
      const plan = await planTransfer(ctx, args.operation, args.ids, args.folderId);
      const decisions = new Map(args.decisions.map((d) => [d.id, d.action]));
      const done: { id: number; new_id: number | null; title: string }[] = [];
      const replaced: number[] = [];
      const skipped: { id: number; title: string; reason: string }[] = [];
      for (const item of plan) {
        if (item.status === "skip") {
          skipped.push({ id: item.id, title: item.title, reason: item.reason });
          continue;
        }
        if (item.status === "conflict" && decisions.get(item.id) !== "replace") {
          skipped.push({ id: item.id, title: item.title, reason: "目的地有重名，没替换" });
          continue;
        }
        const row = await drawingById(ctx, item.id);
        if (!row) {
          skipped.push({ id: item.id, title: item.title, reason: "没找到" });
          continue;
        }
        if (item.status === "conflict") {
          replaced.push(...await trashSameName(ctx, args.folderId, row.title, row.id));
        }
        if (args.operation === "copy") {
          const newId = await copyDrawingRow(ctx, row, args.folderId, item.target_title);
          done.push({ id: row.id, new_id: newId, title: item.target_title });
        } else {
          const retrieved = Boolean(row.trashedAt) && args.folderId !== temp.id;
          await db.update(schema.drawings).set({
            folderId: args.folderId,
            ...(retrieved ? { trashedAt: null, updatedAt: new Date() } : {}),
          }).where(eq(schema.drawings.id, row.id));
          done.push({ id: row.id, new_id: null, title: row.title });
        }
      }
      ctx.invalidateQueries();
      return { done, replaced_ids: replaced, skipped, retention_days: temp.retentionDays };
    },
  }),

  previewFolderTransfer: defineAction({
    description: "整个文件夹复制/移动之前先看指定的目标文件夹（parentId 为空是最外层）：目标下面已经有相同名称的子文件夹时 merge=true，内容合并进去（同名子文件夹也一路合并），conflicts 是合并时重名的文件、界面逐个弹窗问是否替换并带「后面遇到重名的也这样处理」的勾选；没有同名文件夹就 ready 整棵放过去，skip 带原因（系统文件夹不能移动、不能放进它自己或子文件夹、已经在这里等），复制到原地会起「副本」名。只预览，什么都不动。",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      folderId: z.number().int().positive(),
      parentId: z.number().int().positive().nullable(),
    }),
    response: z.object({
      status: z.enum(["ready", "conflict", "skip"]), title: z.string(), target_title: z.string(),
      reason: z.string(), work_count: z.number(), folder_count: z.number(),
      merge: z.boolean(),
      conflicts: z.array(z.object({
        id: z.number(), title: z.string(), conflict_count: z.number(), where: z.string(),
      })),
      retention_days: z.number(),
    }),
    async handler(ctx, args) {
      return {
        ...await planFolderTransfer(ctx, args.operation, args.folderId, args.parentId),
        retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),

  transferFolder: defineAction({
    description: "把一个文件夹连同子文件夹和里面的全部内容复制或移动到指定的目标文件夹（parentId 为空是最外层）：目标下面没有同名文件夹就整棵放过去（复制是独立副本，每个作品整份复制，垃圾桶里已删除的和还在生成的视频不复制；系统文件夹也能复制、副本是永久保存的自建文件夹）；已经有相同名称的子文件夹就把内容合并进去，同名子文件夹也一路合并，没有的子文件夹照样建/搬过去。合并时文件重名和勾选作品一个规矩：decisions 里每个重名的选 replace（旧文件先进临时文件夹垃圾桶、默认 7 天内能找回）或 skip（这个不动，移动时它留在原文件夹），没给决定的重名一律不动。Sunny 被请来做时先 previewFolderTransfer，有重名先问用户是否替换。",
    request: z.object({
      operation: z.enum(["copy", "move"]),
      folderId: z.number().int().positive(),
      parentId: z.number().int().positive().nullable(),
      decisions: z.array(z.object({
        id: z.number().int().positive(),
        action: z.enum(["replace", "skip"]),
      })).max(5000).default([]),
    }),
    response: z.object({
      done: z.boolean(), folder_id: z.number().nullable(), title: z.string(),
      work_count: z.number(), skipped_works: z.number(), merge: z.boolean(),
      source_kept: z.boolean(),
      replaced_ids: z.array(z.number()), reason: z.string(), retention_days: z.number(),
    }),
    async handler(ctx, args) {
      const temp = await ensureTempFolder(ctx);
      const plan = await planFolderTransfer(ctx, args.operation, args.folderId, args.parentId);
      const base = {
        done: false, folder_id: null, title: plan.target_title, work_count: 0,
        skipped_works: 0, merge: plan.merge, source_kept: false,
        replaced_ids: [] as number[], reason: plan.reason,
        retention_days: temp.retentionDays,
      };
      if (plan.status === "skip") return base;
      const folder = await folderById(ctx, args.folderId);
      if (!folder) return { ...base, reason: "这个文件夹没找到" };
      const db = ctx.db<typeof schema>();
      const tree = await folderTree(ctx, folder.id);
      const matched = plan.merge
        ? await folderMergeMatches(ctx, folder, args.parentId, tree)
        : new Map<number, FolderRow>();
      const conflictIds = new Set(plan.conflicts.map((c) => c.id));
      const decisions = new Map(args.decisions.map((d) => [d.id, d.action]));
      const replaced: number[] = [];
      let skippedWorks = 0;
      // One file into its target folder, honouring the replace answers.
      const placeWork = async (row: Row, targetId: number): Promise<boolean> => {
        if (conflictIds.has(row.id)) {
          if (decisions.get(row.id) !== "replace") { skippedWorks++; return false; }
          replaced.push(...await trashSameName(ctx, targetId, row.title, row.id));
        }
        if (args.operation === "copy") {
          if (row.trashedAt || videoDoc(row)?.status === "pending") { skippedWorks++; return false; }
          await copyDrawingRow(ctx, row, targetId, row.title);
        } else {
          await db.update(schema.drawings).set({ folderId: targetId })
            .where(eq(schema.drawings.id, row.id));
        }
        return true;
      };

      if (args.operation === "move" && !plan.merge) {
        await db.update(schema.folders)
          .set({ parentId: args.parentId, name: plan.target_title, updatedAt: new Date() })
          .where(eq(schema.folders.id, folder.id));
        ctx.invalidateQueries();
        return { ...base, done: true, folder_id: folder.id, work_count: plan.work_count, reason: "" };
      }

      if (args.operation === "copy") {
        // Matched folders take the contents in; the rest are created
        // parents-first, then every work lands in its own folder.
        const targetOf = new Map<number, number>();
        for (const old of tree) {
          const existing = matched.get(old.id);
          if (existing) { targetOf.set(old.id, existing.id); continue; }
          const [inserted] = await db.insert(schema.folders).values({
            name: old.id === folder.id ? plan.target_title : old.name,
            parentId: old.id === folder.id ? args.parentId : targetOf.get(old.parentId ?? -1) ?? args.parentId,
            kind: "project",
            retentionDays: old.kind === "project" ? old.retentionDays : 0,
          }).returning({ id: schema.folders.id });
          if (!inserted) throw new Error(`「${old.name}」没复制上，请再试一次。`);
          targetOf.set(old.id, inserted.id);
        }
        const rows = await db.select().from(schema.drawings)
          .orderBy(asc(schema.drawings.createdAt), asc(schema.drawings.id));
        let works = 0;
        for (const row of rows) {
          if (row.folderId == null || !targetOf.has(row.folderId)) continue;
          if (await placeWork(row, targetOf.get(row.folderId) ?? 0)) works++;
        }
        ctx.invalidateQueries();
        return {
          ...base, done: true, folder_id: targetOf.get(folder.id) ?? null,
          work_count: works, skipped_works: skippedWorks, replaced_ids: replaced, reason: "",
        };
      }

      // Moving into a same-name folder: matched folders hand their files
      // over, an unmatched subfolder is reparented whole, and a source
      // folder goes only once nothing is left in it — a file the user
      // said not to replace stays where it was, folder and all.
      let works = 0;
      for (const old of tree) {
        const target = matched.get(old.id);
        if (target) {
          const rows = (await db.select().from(schema.drawings))
            .filter((r) => r.folderId === old.id && !r.trashedAt);
          for (const row of rows) if (await placeWork(row, target.id)) works++;
        } else if (old.parentId != null && matched.has(old.parentId)) {
          const subtree = new Set((await folderTree(ctx, old.id)).map((f) => f.id));
          works += (await db.select().from(schema.drawings))
            .filter((r) => r.folderId != null && subtree.has(r.folderId) && !r.trashedAt).length;
          await db.update(schema.folders)
            .set({ parentId: matched.get(old.parentId)?.id ?? args.parentId, updatedAt: new Date() })
            .where(eq(schema.folders.id, old.id));
        }
      }
      for (const old of [...tree].reverse()) {
        if (!matched.has(old.id)) continue;
        const leftWorks = (await db.select().from(schema.drawings)).some((r) => r.folderId === old.id);
        const leftFolders = (await allFolders(ctx)).some((f) => f.parentId === old.id);
        if (!leftWorks && !leftFolders) {
          await db.delete(schema.folders).where(eq(schema.folders.id, old.id));
        }
      }
      const sourceKept = Boolean(await folderById(ctx, folder.id));
      ctx.invalidateQueries();
      return {
        ...base, done: true, folder_id: matched.get(folder.id)?.id ?? null,
        work_count: works, skipped_works: skippedWorks, source_kept: sourceKept,
        replaced_ids: replaced, reason: "",
      };
    },
  }),

  deleteFolderWithContents: defineAction({
    description: "把一个自建文件夹连同子文件夹和里面的全部内容一起删除：内容不是销毁，整份放进临时文件夹这个垃圾桶、标上已删除，默认 7 天内能逐个找回，文件夹本身删掉。系统文件夹（临时和九个默认）删不掉；只删文件夹、作品移到上一级用 deleteFolder。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      deleted_ids: z.array(z.number()), retention_days: z.number(),
    }),
    async handler(ctx, args) {
      const folder = await folderById(ctx, args.id);
      if (!folder) throw new Error("这个文件夹没找到");
      if (folder.kind !== "project") {
        throw new Error(folder.kind === "temp" ? "临时文件夹是系统自带的，不能删" : "默认文件夹和标签区对应，不能删");
      }
      const deleted = await removeFolderTree(ctx, folder.id);
      ctx.invalidateQueries();
      return { deleted_ids: deleted, retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),

  setDrawingTags: defineAction({
    description: "给一个或多个作品打标签（角色/物品/怪物/场景或自定义）：mode=replace 换成这组，mode=add 在原有标签上加。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
      tags: z.array(z.string().max(40)).max(12),
      mode: z.enum(["replace", "add"]).default("replace"),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        const tags = cleanTags(args.mode === "add" ? [...tagsOf(row), ...args.tags] : args.tags);
        await db.update(schema.drawings).set({ tags: JSON.stringify(tags) }).where(eq(schema.drawings.id, id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setFavoriteMany: defineAction({
    description: "批量收藏或取消收藏作品；收藏的永远不自动删除，也不会被批量删除带走；垃圾桶里已删除的收藏了就是找回。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500), favorite: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row) continue;
        if (args.favorite && row.trashedAt) await restoreRow(ctx, row);
        await db.update(schema.drawings).set({ favorite: args.favorite }).where(eq(schema.drawings.id, id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getAiState: defineAction({
    description: "实时取出 AI 生成的当前提示词、风格、尺寸、当前图片、全部生成历史（每条都是生成的内容和当时的提示词一起，每次生成一张独立图片，重新生成不覆盖前面的）和 AI图→涂画单向联动开关 ai_link；用户聊天提需求时 Sunny 先调用它看当前图和提示词。",
    request: z.object({}),
    response: z.object({
      prompt: z.string(),
      style: z.string(),
      size: z.string(),
      current: aiImageSchema.nullable(),
      history: z.array(aiImageSchema),
      ai_link: z.boolean(),
      ai_link_layer_id: z.string().nullable(),
    }),
    async handler(ctx) {
      return aiState(ctx);
    },
  }),

  updateAiPrompt: defineAction({
    description: "把 AI 提示词（和可选的风格、尺寸）写回画板提示词框；用户打字时自动同步，Sunny 在聊天里帮用户改提示词后也调用它。",
    request: z.object({
      prompt: z.string().max(1000),
      style: aiStyleSchema.optional(),
      size: aiSizeSchema.optional(),
    }),
    response: z.object({ ok: z.boolean(), prompt: z.string(), style: z.string(), size: z.string() }),
    async handler(ctx, args) {
      await patchBoard(ctx, {
        aiPrompt: args.prompt,
        ...(args.style ? { aiStyle: args.style } : {}),
        ...(args.size ? { aiSize: args.size } : {}),
      });
      const state = await aiState(ctx);
      ctx.invalidateQueries();
      return { ok: true, prompt: state.prompt, style: state.style, size: state.size };
    },
  }),

  clearAiPrompt: defineAction({
    description: "清空 AI 区提示词，并同时收起当前显示的效果图；不弹窗，清空前的当前提示词和图片先自动放进临时文件夹成一条 AI 历史（本来就在临时文件夹且没改过就不重复存），默认 7 天内能选回来，生成过的图片不删除，风格和尺寸不变。current 传屏幕上正在编辑的提示词/风格/尺寸，免得还没同步完的字漏掉。",
    request: z.object({ current: aiCurrentSchema.optional() }),
    response: z.object({ ok: z.boolean(), saved_id: z.number().nullable(), retention_days: z.number(), message: z.string() }),
    async handler(ctx, args) {
      const kept = await keepCurrentAiInTemp(ctx, args.current);
      await patchBoard(ctx, { aiPrompt: "", aiImageId: null });
      ctx.invalidateQueries();
      return { ok: true, saved_id: kept.id, retention_days: kept.retention_days, message: kept.message };
    },
  }),

  generateAiImage: defineAction({
    description: "按提示词、风格（pixel/product/three/illustration）和尺寸（square/portrait/landscape）生成一张新的 AI 图片并显示为当前图；同一提示词可以反复调用像抽卡一样再生成，每次都是独立图片进下方历史和素材管理；不弹窗，生成前当前提示词和图片若还没原样在临时文件夹，先自动放进去，不会丢。",
    request: z.object({
      prompt: z.string().trim().min(1, "先写一句提示词").max(1000),
      style: aiStyleSchema,
      size: aiSizeSchema,
    }),
    response: z.object({ image: aiImageSchema, saved_id: z.number().nullable(), message: z.string() }),
    async handler(ctx, args) {
      const kept = await keepCurrentAiInTemp(ctx, args, null, false);
      const previous = await aiGenerationCount(ctx, args.prompt, args.style, args.size);
      await patchBoard(ctx, { aiPrompt: args.prompt, aiStyle: args.style, aiSize: args.size });
      // The stored prompt stays exactly what the user wrote. On a repeat,
      // only the request to the image model adds that this is another
      // independent draw, so "再生成一张" does not aim at a copy.
      const again = previous
        ? `\n这是同一提示词的第 ${previous + 1} 次独立生成。保留提示词要求的主体和关键细节，在不违背提示词的前提下换一种构图、视角、姿态或细节安排，让这一张和前面的效果明显不同。`
        : "";
      let media;
      try {
        media = await ctx.tool.generate_media(
          `${args.prompt}\n风格：${AI_STYLES[args.style]}。不要水印，不要无关文字。${again}`,
          { orientation: args.size },
        );
      } catch {
        throw new Error("AI 图片没生成出来，提示词已经保存，请稍后再试一次。");
      }
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db
        .insert(schema.drawings)
        .values({
          title: `${args.prompt.slice(0, 28)} · AI图`,
          document: JSON.stringify({ kind: "image", ai: true, prompt: args.prompt, style: args.style, size: args.size }),
          imageBlobKey: media.blobKey,
          origin: "sunny",
          ...(await placeForNewWork(ctx)),
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("AI 图片生成了但没存上，请再试一次。");
      await patchBoard(ctx, { aiImageId: inserted.id });
      ctx.invalidateQueries();
      const row = await drawingById(ctx, inserted.id);
      const image = row ? await aiImage(ctx, row) : null;
      if (!image) throw new Error("AI 图片没存上，请再试一次。");
      return { image, saved_id: kept.id, message: kept.message };
    },
  }),

  restoreAiVersion: defineAction({
    description: "从 AI 生成历史里直接选中一条（每条都是生成的内容和当时的提示词一起，覆盖前留下的也一样）：不用弹窗、不需要确认，换掉之前当前正在编辑的提示词、风格、尺寸和图片先自动放进临时文件夹成一条 AI 历史（还没生成过的提示词修改也在，当前本来就原样在临时文件夹则不重复存），默认 7 天内能从 AI 历史或素材管理选回来；然后点选的这条成为当前大图，它的提示词、风格和尺寸一起回来，其他历史原样保留。current 传屏幕上正在编辑的提示词/风格/尺寸，免得还没同步完的字漏掉；Sunny 直接调用也走同一条自动留档路。",
    request: z.object({ id: z.number().int().positive(), current: aiCurrentSchema.optional() }),
    response: z.object({
      image: aiImageSchema, saved_id: z.number().nullable(),
      retention_days: z.number(), message: z.string(),
    }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      const row = found ? await restoreRow(ctx, found) : null;
      const image = row ? await aiImage(ctx, row) : null;
      if (!row || !image) throw new Error("这张 AI 历史图没找到。");
      const kept = await keepCurrentAiInTemp(ctx, args.current, row);
      await patchBoard(ctx, { aiPrompt: image.prompt, aiStyle: image.style, aiSize: image.size, aiImageId: image.id });
      ctx.invalidateQueries();
      return { image, saved_id: kept.id, retention_days: kept.retention_days, message: kept.message };
    },
  }),

  setAiLink: defineAction({
    description: "拨 AI图和涂画的单向联动开关（只放在 AI图区、涂画区不放联动开关，看得见开还是关，和照片联动默认都关着、涂画联动二选一，各台设备同步，getAiState 和心跳里是 ai_link；打开它会把原来开着的照片联动自动切成关闭并在界面说明，默认关着是免得用户在 AI图随便操作就改动涂画）。因为 AI图有提示词、笔画变不回提示词，联动只有 AI图 → 涂画一个方向，涂画怎么改都不会反过来改 AI图、提示词或生成历史。关着：生成、点选历史都不动涂画，只能自己点「放到画板继续画」或「半透明描摹」。打开：画板把当前 AI图导到涂画区所选图层（默认底图、最底下；AI区联动开关那里可选当前涂画的其他已有图层，setAiLinkLayer），之后新生成的、点选历史的那张也导到同一设置；其他图层包括底图都保留不动。联动不需要确认、不弹窗：联动只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹（默认 7 天），不把整幅涂画扔进临时文件夹，原作品点撤销也能退回联动前。这样可以在底图之上再放 AI图。",
    request: z.object({ on: z.boolean() }),
    response: z.object({ ai_link: z.boolean(), photo_link: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const before = await ensureBoard(ctx);
      // 涂画的联动二选一: both switches default off, and turning this one
      // on turns the photo one off in the same write, never both at once.
      await patchBoard(ctx, {
        aiLink: args.on,
        ...(args.on ? { photoLink: false } : {}),
        pendingPhotoLink: null,
      });
      ctx.invalidateQueries();
      return {
        ai_link: args.on,
        photo_link: args.on ? false : before.photoLink,
        message: args.on
          ? `${before.photoLink ? "原来开着的照片联动已自动切成关闭（涂画联动在照片区和 AI图之间二选一）。" : ""}AI 单向联动开了：只有 AI图导到涂画区所选图层（默认底图、最底下），涂画不会反过来改 AI图和提示词；只换选中的那个图层，其他图层包括底图都保留不动；那一层原来有内容，只把那一层旧内容进临时文件夹，不弹窗`
          : "AI 单向联动关了。之后生成或点选 AI 历史都不会动涂画区，也不会改动涂画；想放过去自己点「放到画板继续画」或「半透明描摹」",
      };
    },
  }),

  setAiLinkLayer: defineAction({
    description: "选 AI图单向联动到涂画的哪一个图层（选择器只放在 AI图区联动开关那里，各台同步，getAiState/心跳里是 ai_link_layer_id）。layerId 为 null 是默认底图：最底下已经是 AI联动层就用它，没有就在最底下新建一层，上面的图层不动。传当前涂画已有图层的 id，就是让那一层成为 AI联动层：AI图只换选中的那个图层，其他图层包括底图都保留不动；图层不在当前涂画里就拒绝。开关关着时只保存设置；开着时画板随后把当前 AI图直接导到新图层，不弹窗；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进去。",
    request: z.object({ layerId: z.string().max(80).nullable() }),
    response: z.object({
      ai_link_layer_id: z.string().nullable(), layer_name: z.string(), message: z.string(),
    }),
    async handler(ctx, args) {
      const board = await ensureBoard(ctx);
      const checked = await checkedLinkLayerId(ctx, board, args.layerId);
      await patchBoard(ctx, { aiLinkLayerId: checked.id });
      ctx.invalidateQueries();
      return {
        ai_link_layer_id: checked.id, layer_name: checked.name,
        message: board.aiLink
          ? `AI 联动图层已选「${checked.name}」`
          : `AI 联动图层已选「${checked.name}」。联动还关着，打开后 AI图就进这一层`,
      };
    },
  }),

  putAiOnSketch: defineAction({
    description: "把一张 AI图单向导到涂画所选图层（默认底图、最底下；AI区联动开关那里可选当前涂画的其他已有图层，layerId 省了用保存的设置，null 是底图。mode draw 是不透明并选中这一层，trace 是这一层半透明描摹并选中绘画层；纸张尺寸不变，其他图层包括底图都保留不动，涂画修改永远不会反过来改 AI图、提示词或历史）。涂画是空的就直接导过去；已经正好在所选图层就不重复改。不需要确认、不弹窗：联动只换选中的那个图层，其他图层包括底图都保留不动；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹（默认 7 天），不把整幅涂画扔进临时文件夹，原作品点撤销也能退回联动前。这样可以在底图之上再放 AI图。同一张图已经在目标层时保留那一层笔画。",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["draw", "trace"]).default("draw"),
      layerId: z.string().max(80).nullable().optional(),
    }),
    response: aiLinkResultSchema,
    async handler(ctx, args) {
      return putAiIntoSketch(ctx, args.id, args.mode, args.layerId);
    },
  }),

  requestVideo: defineAction({
    description: "视频区生成动画：把选中的来源画作（当前涂画/像素/3D/AI图/素材管理任一幅的最新样子）和动作提示词发给 Sunny 后台，先建一条生成中的视频，生成完写回视频区播放，可导出 MP4/GIF，改了原画可再调用重新生成；同一来源只保留最新一条视频，新版成功后旧视频自动删除，收藏的不删。",
    request: z.object({
      sourceId: z.number().int().positive().nullable(),
      sourceTitle: z.string().max(80),
      prompt: z.string().trim().min(1, "先写一句动作，比如让小孩跑起来").max(500),
      imageBase64: z.string().min(100).max(6_000_000),
      mimeType: z.enum(["image/png", "image/jpeg"]),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      await patchBoard(ctx, { videoPrompt: args.prompt });
      return createVideoJob(ctx, args);
    },
  }),

  getVideoState: defineAction({
    description: "取出视频区当前状态：动作提示词、来源画作（kind 为 sketch/pixel/three/ai/drawing）和视频（每个来源最新一条，另加收藏的；提示词、状态、收藏、播放地址）；用户在聊天里口头提修改意见时 Sunny 先调用它。",
    request: z.object({}),
    response: z.object({
      prompt: z.string(),
      source_kind: z.string(),
      source_id: z.number().nullable(),
      videos: z.array(z.object({
        id: z.number(), title: z.string(), prompt: z.string(), status: z.string(),
        source_id: z.number().nullable(), source_title: z.string(), favorite: z.boolean(),
        url: z.string().nullable(), created_at: z.string(),
      })),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.createdAt)).limit(250);
      const videos = [];
      for (const row of rows) {
        const doc = videoDoc(row);
        if (!doc) continue;
        videos.push({
          id: row.id, title: row.title, prompt: doc.prompt, status: doc.status,
          source_id: row.sourceId, source_title: doc.sourceTitle ?? "", favorite: row.favorite,
          url: doc.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
          created_at: row.createdAt.toISOString(),
        });
      }
      return { prompt: state.videoPrompt, source_kind: state.videoSourceKind, source_id: state.videoSourceId, videos };
    },
  }),

  updateVideoState: defineAction({
    description: "把视频区动作提示词和来源画作写回服务端；用户在画板里改时自动同步，Sunny 在聊天里按用户口头意见改提示词后也调用它，视频区会自己更新。",
    request: z.object({
      prompt: z.string().max(500).optional(),
      sourceKind: z.enum(["sketch", "pixel", "three", "ai", "drawing"]).optional(),
      sourceId: z.number().int().positive().nullable().optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await patchBoard(ctx, {
        ...(args.prompt !== undefined ? { videoPrompt: args.prompt } : {}),
        ...(args.sourceKind ? { videoSourceKind: args.sourceKind } : {}),
        ...(args.sourceId !== undefined ? { videoSourceId: args.sourceId } : {}),
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  regenerateVideo: defineAction({
    description: "按新提示词重新生成视频（Sunny 在聊天里听完用户口头修改意见后调用）：默认用最近一版视频的原画图片，也可以传 fromVideoId 指定某一版；新版回到视频区播放；生成成功后覆盖同一来源的旧视频，只留最新一条，收藏的不删。原画改过时请让用户在视频区点重新生成，那样用的是最新原画。",
    request: z.object({
      prompt: z.string().trim().min(1).max(500).optional(),
      fromVideoId: z.number().int().positive().optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const state = await ensureBoard(ctx);
      const prompt = args.prompt?.trim() || state.videoPrompt.trim();
      if (!prompt) throw new Error("还没有动作提示词，先写一句动作。");
      let base = args.fromVideoId ? await drawingById(ctx, args.fromVideoId) : null;
      if (!base) {
        const rows = await db.select().from(schema.drawings).where(isNull(schema.drawings.trashedAt)).orderBy(desc(schema.drawings.createdAt)).limit(250);
        base = rows.find((r) => videoDoc(r)) ?? null;
      }
      const baseDoc = base ? videoDoc(base) : null;
      if (!base || !baseDoc) throw new Error("还没有视频可以重新生成，先在视频区生成第一版。");
      const [image] = await db.select().from(schema.videoSourceImages)
        .where(eq(schema.videoSourceImages.videoId, base.id)).limit(1);
      const imageBase64 = image?.imageBase64 ?? baseDoc.imageBase64;
      if (!imageBase64) throw new Error("这一版的原画图片没留着，请在视频区选原画重新生成一次。");
      await patchBoard(ctx, { videoPrompt: prompt });
      return createVideoJob(ctx, {
        sourceId: base.sourceId,
        sourceTitle: baseDoc.sourceTitle ?? "",
        prompt,
        imageBase64,
        mimeType: image?.mimeType ?? baseDoc.mimeType ?? "image/png",
      });
    },
  }),

  getVideoJob: defineAction({
    description: "Sunny 后台生成视频时取出待生成任务：用户画作图片（base64）和动作提示词。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(),
      prompt: z.string(),
      sourceTitle: z.string(),
      imageBase64: z.string(),
      mimeType: z.string(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? videoDoc(row) : null;
      const db = ctx.db<typeof schema>();
      const [image] = await db.select().from(schema.videoSourceImages)
        .where(eq(schema.videoSourceImages.videoId, args.id)).limit(1);
      const imageBase64 = image?.imageBase64 ?? doc?.imageBase64;
      if (!row || !doc || !imageBase64) throw new Error("这个视频任务没找到，或已经处理完了。");
      return {
        id: row.id,
        prompt: doc.prompt,
        sourceTitle: doc.sourceTitle ?? "",
        imageBase64,
        mimeType: image?.mimeType ?? doc.mimeType ?? "image/png",
      };
    },
  }),

  saveVideoResult: defineAction({
    description: "Sunny 把生成的视频写回小卓画板：mp4Base64 可传 $file 文件路径；失败时传一句中文 error。结果显示在「素材管理」里，可播放、导出 MP4/GIF。",
    request: z.object({
      id: z.number().int().positive(),
      mp4Base64: z.string().max(160_000_000).optional(),
      error: z.string().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? videoDoc(row) : null;
      if (!row || !doc) throw new Error("这个视频任务没找到。");
      const db = ctx.db<typeof schema>();
      let next: VideoDoc;
      const bytes = args.mp4Base64 ? base64ToBytes(args.mp4Base64) : null;
      if (bytes && bytes.length > 1000) {
        const key = `videos/${args.id}.mp4`;
        await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
        next = { kind: "video", prompt: doc.prompt, status: "done", sourceTitle: doc.sourceTitle, videoBlobKey: key };
      } else {
        next = {
          kind: "video",
          prompt: doc.prompt,
          status: "failed",
          sourceTitle: doc.sourceTitle,
          error: args.error?.trim() || "视频没生成出来，动作提示词还在，请再试一次。",
        };
      }
      await db.update(schema.drawings).set({ document: JSON.stringify(next), updatedAt: new Date() }).where(eq(schema.drawings.id, args.id));
      // Success overwrites the previous video for this source (favourites stay).
      if (next.status === "done") await pruneSourceVideos(ctx, args.id, row.sourceId, doc.sourceTitle, false);
      ctx.invalidateQueries();
      return { id: args.id, status: next.status };
    },
  }),

  getStorage: defineAction({
    description: "素材管理的空间数据：每个作品的大小、收藏、所在文件夹、是否正在打开和按所属文件夹保留期限算的到期时间，以及总占用和临时文件夹期限。",
    request: z.object({}),
    response: z.object({
      total_bytes: z.number(),
      retention_days: z.number(),
      items: z.array(z.object({
        id: z.number(), title: z.string(), mode: z.string(), asset_type: z.string(), origin: z.string(),
        is_draft: z.boolean(), favorite: z.boolean(), open: z.boolean(), folder_id: z.number().nullable(),
        status: z.string().nullable(), source_id: z.number().nullable(),
        bytes: z.number(), imageUrl: z.string().nullable(), video_url: z.string().nullable(),
        created_at: z.string(), updated_at: z.string(), expires_at: z.string().nullable(),
        trashed_at: z.string().nullable(),
      })),
    }),
    async handler(ctx) {
      await ensureBoard(ctx);
      const temp = await ensureTempFolder(ctx);
      const folderMap = new Map((await allFolders(ctx)).map((f) => [f.id, f]));
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.drawings).orderBy(desc(schema.drawings.updatedAt));
      const sources = await db.select().from(schema.videoSourceImages);
      const photoBytes = await db.select().from(schema.photoImages);
      const audioBytes = await db.select().from(schema.audioFiles);
      const historyRows = await db.select().from(schema.undoHistories);
      const historyBytes = new Map(historyRows.map((h) => [h.drawingId, h.past.length + h.future.length]));
      const blobSizes = new Map((await ctx.blobs.list()).map((b) => [b.key, b.sizeBytes]));
      const open = await openIds(ctx);
      const protectedIds = await openIds(ctx, false);
      const items = await Promise.all(rows.map(async (row) => {
        const doc = videoDoc(row);
        const bytes =
          (row.imageBlobKey ? blobSizes.get(row.imageBlobKey) ?? 0 : 0) +
          (doc?.videoBlobKey ? blobSizes.get(doc.videoBlobKey) ?? 0 : 0) +
          row.document.length +
          (sources.find((s) => s.videoId === row.id)?.imageBase64.length ?? 0) +
          (photoBytes.find((s) => s.photoId === row.id)?.imageBase64.length ?? 0) +
          (audioBytes.find((s) => s.audioId === row.id)?.audioBase64.length ?? 0) +
          ((audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey) ? blobSizes.get(audioDoc(row)?.audioBlobKey ?? voicePackDoc(row)?.audioBlobKey ?? "") ?? 0 : 0) +
          (historyBytes.get(row.id) ?? 0);
        return {
          id: row.id, title: row.title, mode: modeOf(row.document), asset_type: assetTypeOf(row.document), origin: row.origin,
          is_draft: row.isDraft, favorite: row.favorite, open: open.has(row.id), folder_id: row.folderId,
          status: doc?.status ?? null, source_id: row.sourceId, bytes,
          imageUrl: row.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
          video_url: doc?.videoBlobKey ? await blobUrl(ctx, doc.videoBlobKey) : null,
          created_at: row.createdAt.toISOString(), updated_at: row.updatedAt.toISOString(),
          // Binned work counts from the deletion, favourite or not;
          // ordinary work from its last change, favourites exempt.
          expires_at: expiryOf(row, folderMap, protectedIds)?.toISOString() ?? null,
          trashed_at: row.trashedAt ? row.trashedAt.toISOString() : null,
        };
      }));
      const blobTotal = [...blobSizes.values()].reduce((a, b) => a + b, 0);
      const dbTotal = rows.reduce((a, r) => a + r.document.length, 0)
        + sources.reduce((a, s) => a + s.imageBase64.length, 0)
        + photoBytes.reduce((a, s) => a + s.imageBase64.length, 0)
        + audioBytes.reduce((a, s) => a + s.audioBase64.length, 0)
        + historyRows.reduce((a, h) => a + h.past.length + h.future.length, 0);
      return { total_bytes: blobTotal + dbTotal, retention_days: temp.retentionDays, items };
    },
  }),

  setFavorite: defineAction({
    description: "把一幅画、视频或 AI 图标记收藏/保留（收藏不会被自动清理或批量删除；垃圾桶里已删除的收藏了就是找回），或取消收藏。",
    request: z.object({ id: z.number().int().positive(), favorite: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const row = await drawingById(ctx, args.id);
      if (args.favorite && row?.trashedAt) await restoreRow(ctx, row);
      await db.update(schema.drawings).set({ favorite: args.favorite }).where(eq(schema.drawings.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteMany: defineAction({
    description: "批量删除选中的作品（任何区、任何类型）：不是销毁，整份原样放进临时文件夹这个垃圾桶、标上已删除，默认 7 天内能从素材管理找回或提到其他文件夹，期限到了每日清理才真删；收藏的和已经在垃圾桶里的一律跳过，返回实际放进垃圾桶的 id 和临时文件夹期限天数。",
    request: z.object({ ids: z.array(z.number().int().positive()).max(5000) }),
    response: z.object({ deleted: z.array(z.number()), retention_days: z.number() }),
    async handler(ctx, args) {
      const deleted: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row || row.favorite) continue;
        if (await trashRow(ctx, row)) deleted.push(id);
      }
      ctx.invalidateQueries();
      return { deleted, retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),

  restoreDrawings: defineAction({
    description: "把垃圾桶里已删除的作品找回：去掉已删除标记，留在临时文件夹成普通临时作品、期限从现在重新起算（想长留再移到项目/自建文件夹或收藏）。用户说「把刚才删掉的那张照片找回来」时，Sunny 先 listDrawings 认准 trashed_at 不为空的那份，再调用它，或直接 openPhoto/openAudio 打开（打开本身就是找回）。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({ restored: z.array(z.number()) }),
    async handler(ctx, args) {
      const restored: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        if (!row?.trashedAt) continue;
        await restoreRow(ctx, row);
        restored.push(id);
      }
      if (restored.length) ctx.invalidateQueries();
      return { restored };
    },
  }),

  deleteForever: defineAction({
    description: "把已经在临时文件夹垃圾桶里的一份作品马上彻底删除、文件一起销毁，找不回；还没点过删除的作品这里删不掉（先 deleteDrawing 进垃圾桶）。只有用户明说彻底删、不要了才调用，平时等期限到了每日清理自己删。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row?.trashedAt) return { ok: false };
      await deleteRow(ctx, args.id);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  previewEmptyTempFolder: defineAction({
    description: "预览素材管理清空临时文件夹会永久删除什么：不传 ids 是全部清空，传 ids 是只看用户勾选的临时内容、选择性清空；已删除和没点删除的临时内容都算，收藏也算，正在打开、正在使用或处理中的，以及被保留作品或其撤销记录引用的原图会留下，避免当前画布被清掉或项目作品缺图。只预览，不删除；转移到其他文件夹用 moveDrawings。",
    request: z.object({ ids: z.array(z.number().int().positive()).max(5000).optional() }),
    response: z.object({
      total_count: z.number(),
      delete_ids: z.array(z.number()),
      delete_count: z.number(),
      trashed_count: z.number(),
      ordinary_count: z.number(),
      favorite_count: z.number(),
      bytes: z.number(),
      kept_open_count: z.number(),
      kept_referenced_count: z.number(),
      unavailable_count: z.number(),
    }),
    async handler(ctx, args) {
      const plan = await tempFolderEmptyPlan(ctx);
      const requested = args.ids ? new Set(args.ids) : null;
      const inScope = (row: Row) => !requested || requested.has(row.id);
      const scopeRows = plan.tempRows.filter(inScope);
      const eligible = plan.eligible.filter(inScope);
      const deleteIds = eligible.map((row) => row.id);
      return {
        total_count: scopeRows.length,
        delete_ids: deleteIds,
        delete_count: deleteIds.length,
        trashed_count: eligible.filter((row) => row.trashedAt).length,
        ordinary_count: eligible.filter((row) => !row.trashedAt).length,
        favorite_count: eligible.filter((row) => row.favorite).length,
        bytes: plan.bytesFor(deleteIds),
        kept_open_count: plan.keptOpen.filter(inScope).length,
        kept_referenced_count: plan.keptReferenced.filter(inScope).length,
        unavailable_count: requested ? requested.size - scopeRows.length : 0,
      };
    },
  }),

  emptyTempFolder: defineAction({
    description: "在用户看过 previewEmptyTempFolder 的数量并明确确认后，永久清空临时文件夹中确认的那些内容（已删除、没点删除的临时内容和其中收藏都真删，文件和撤销记录一起销毁，找不回）；服务端会重新核对，只删仍可安全清除的确认 id，正在打开/使用/处理中的、被保留作品引用的、确认后刚进来的和其他文件夹内容都不动。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(5000) }),
    response: z.object({
      deleted: z.array(z.number()),
      skipped_ids: z.array(z.number()),
      failed_ids: z.array(z.number()),
      bytes: z.number(),
      kept_open_count: z.number(),
      kept_referenced_count: z.number(),
    }),
    async handler(ctx, args) {
      const plan = await tempFolderEmptyPlan(ctx);
      const eligible = new Set(plan.eligible.map((row) => row.id));
      const requested = [...new Set(args.ids)];
      const skipped = requested.filter((id) => !eligible.has(id));
      const deleted: number[] = [];
      const failed: number[] = [];
      for (const id of requested.filter((item) => eligible.has(item))) {
        try {
          await deleteRow(ctx, id);
          deleted.push(id);
        } catch {
          failed.push(id);
        }
      }
      if (deleted.length) ctx.invalidateQueries();
      return {
        deleted,
        skipped_ids: skipped,
        failed_ids: failed,
        bytes: plan.bytesFor(deleted),
        kept_open_count: plan.keptOpen.length,
        kept_referenced_count: plan.keptReferenced.length,
      };
    },
  }),

  updateRetention: defineAction({
    description: "设置系统临时文件夹的保留期限（默认 7 天，0 表示永久）；其他文件夹各有自己的期限属性，收藏永远豁免。",
    request: z.object({ days: z.number().int().min(0).max(365) }),
    response: z.object({ retention_days: z.number() }),
    async handler(ctx, args) {
      const temp = await ensureTempFolder(ctx);
      await ctx.db<typeof schema>().update(schema.folders)
        .set({ retentionDays: args.days, updatedAt: new Date() }).where(eq(schema.folders.id, temp.id));
      await patchBoard(ctx, { retentionDays: args.days });
      ctx.invalidateQueries();
      return { retention_days: args.days };
    },
  }),

  cleanupExpired: defineAction({
    description: "自动清理过期作品，每天定时跑一次：按所属文件夹的保留期限真正删掉到期的（临时文件夹默认 7 天，用户自建默认永久）。垃圾桶里用户点了删除的从点删除那一刻起算，7 天没找回、没提到其他文件夹就真删，收藏过的也一样；没删过的普通作品从最后修改起算，收藏、正在打开的画和底图层原图不删，照片、录音音频和实时帧在临时文件夹到期就删、哪怕还开在自己的区里。",
    request: z.object({}),
    response: z.object({ deleted: z.array(z.number()), retention_days: z.number() }),
    async handler(ctx) {
      await ensureBoard(ctx);
      const temp = await ensureTempFolder(ctx);
      const folderMap = new Map((await allFolders(ctx)).map((f) => [f.id, f]));
      const db = ctx.db<typeof schema>();
      const open = await openIds(ctx, false);
      const rows = await db.select().from(schema.drawings);
      const deleted: number[] = [];
      for (const row of rows) {
        const expires = expiryOf(row, folderMap, open);
        if (!expires || expires.getTime() > Date.now()) continue;
        await deleteRow(ctx, row.id);
        deleted.push(row.id);
      }
      if (deleted.length) ctx.invalidateQueries();
      return { deleted, retention_days: temp.retentionDays };
    },
  }),

  getPhotoState: defineAction({
    description: "取出照片区当前状态：正在打开的照片（含编辑状态 document）和全部照片版本；照片区打开时靠它恢复，Sunny 写回新版后这里会自己更新。",
    request: z.object({}),
    response: z.object({
      current: photoSummarySchema.nullable(),
      photos: z.array(photoSummarySchema),
      history: historyCountsSchema,
      photo_link: z.boolean(),
      photo_link_layer_id: z.string().nullable(),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      const rows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"photo"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.updatedAt), desc(schema.drawings.id)).limit(650))
        .filter((row) => photoDoc(row));
      const photos = await Promise.all(rows.map((row) => photoSummary(ctx, row)));
      const current = photos.find((p) => p.id === state.photoId) ?? photos[0] ?? null;
      return { current, photos, history: countsOf(await undoHistoryOf(ctx, current?.id)), photo_link: state.photoLink, photo_link_layer_id: state.photoLinkLayerId };
    },
  }),

  setPhotoLink: defineAction({
    description: "拨照片和涂画的联动开关（只放在照片区，涂画区不放联动开关，看得见开还是关；和 AI图单向联动默认都关着、涂画联动二选一，打开这个会把原来开着的 AI 联动自动切成关闭并在界面说明，各台设备同步）。关着：拍照、上传、打开别的照片、改照片都不会动涂画区，已经垫在涂画底图层的那张在被改之前先冻结成副本，重开也还是原来的样子。打开：照片区当前这张会导到涂画所选图层（默认底图、最底下；照片区联动开关那里可选当前涂画的其他已有图层，setPhotoLinkLayer），之后新拍/上传/打开的照片、实时帧放进照片区的、Sunny 改好的新版也一样，其他图层包括底图都保留不动；联动不需要确认、不弹窗：只换选中的那个图层，不把整幅涂画扔进临时文件夹。改已经在所选图层里的同一张、那一层跟着变（笔画不动，照片自己的撤销能退回，不会每笔塞一份历史）。新照片换掉选中图层原来的内容时，只把那一层旧内容单独放进素材管理临时文件夹（标题带图层名和「联动前」，照片冻结，期限从这一刻起算、默认 7 天），其他图层包括底图都留在原作品里；原作品点撤销也能退回，提到其他文件夹或收藏长留。涂画是空的就直接垫，不另存空白历史；涂画满 12 层、最底下又不是照片联动层、也没选已有图层时联动不过去并如实说明，原内容不动。用户在聊天里说打开/关掉照片联动时 Sunny 也调用它，不要自己猜开关状态，getPhotoState 和心跳里都有 photo_link。",
    request: z.object({ on: z.boolean() }),
    response: z.object({
      photo_link: z.boolean(),
      ai_link: z.boolean(),
      link: photoLinkResultSchema,
      sketch_id: z.number().nullable(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const before = await ensureBoard(ctx);
      // 涂画的联动二选一, the other half of setAiLink: both default off,
      // turning the photo one on turns the AI one off in the same write.
      await patchBoard(ctx, {
        photoLink: args.on,
        ...(args.on ? { aiLink: false } : {}),
        pendingPhotoLink: null,
      });
      const switched = args.on && before.aiLink
        ? "原来开着的 AI图单向联动已自动切成关闭（涂画联动在照片区和 AI图之间二选一）。"
        : "";
      const temp = await ensureTempFolder(ctx);
      const quiet = photoLinkResult(temp.retentionDays);
      if (!args.on) {
        ctx.invalidateQueries();
        return {
          photo_link: false, ai_link: before.aiLink, link: quiet, sketch_id: (await ensureBoard(ctx)).sketchId,
          message: "联动关了。之后拍照、上传、改照片都不会动涂画区，已经垫在涂画里的那张也停在原来的样子",
        };
      }
      const board = await ensureBoard(ctx);
      const current = await currentPhotoRow(ctx, board);
      if (!current) {
        ctx.invalidateQueries();
        return {
          photo_link: true, ai_link: false, link: quiet, sketch_id: board.sketchId,
          message: `${switched}联动开了。还没有照片，拍一张或上传一张就会导到涂画所选图层（默认底图、最底下）；只换选中的那个图层，其他图层包括底图都保留不动；那一层原来有内容，只把那一层旧内容进临时文件夹，不弹窗`,
        };
      }
      const link = await putPhotoIntoSketch(ctx, current.id, "link");
      ctx.invalidateQueries();
      return {
        photo_link: true, ai_link: false, link, sketch_id: (await ensureBoard(ctx)).sketchId,
        message: link.message
          ? `${switched}联动开了。${link.message}`
          : `${switched}联动开了。这张照片已经在涂画所选图层里，之后改它那一层跟着变；新拍或上传的照片直接联动、不弹窗，只换选中的那个图层，其他图层包括底图都保留不动；那一层旧内容单独进临时文件夹`,
      };
    },
  }),

  setPhotoLinkLayer: defineAction({
    description: "选照片联动到涂画的哪一个图层（选择器只放在照片区联动开关那里，各台同步，getPhotoState/心跳里是 photo_link_layer_id）。layerId 为 null 是默认底图：最底下已经是照片联动层就用它，没有就在最底下新建一层，上面的图层不动。传当前涂画已有图层的 id，就是让那一层成为照片联动层：照片只换选中的那个图层，其他图层包括底图都保留不动；图层不在当前涂画里就拒绝。开关关着时只保存设置；开着时当前照片随后直接导到新图层，不弹窗；选中图层原来有内容，只把那一层旧内容单独放进临时文件夹，不把整幅涂画扔进去。",
    request: z.object({ layerId: z.string().max(80).nullable() }),
    response: z.object({
      photo_link_layer_id: z.string().nullable(), layer_name: z.string(),
      link: photoLinkResultSchema, sketch_id: z.number().nullable(), message: z.string(),
    }),
    async handler(ctx, args) {
      const board = await ensureBoard(ctx);
      const checked = await checkedLinkLayerId(ctx, board, args.layerId);
      await patchBoard(ctx, { photoLinkLayerId: checked.id });
      const quiet = await quietPhotoLink(ctx);
      if (!board.photoLink) {
        ctx.invalidateQueries();
        return {
          photo_link_layer_id: checked.id, layer_name: checked.name, link: quiet,
          sketch_id: board.sketchId,
          message: `照片联动图层已选「${checked.name}」。联动还关着，打开后照片就进这一层`,
        };
      }
      const current = await currentPhotoRow(ctx, board);
      if (!current) {
        ctx.invalidateQueries();
        return {
          photo_link_layer_id: checked.id, layer_name: checked.name, link: quiet,
          sketch_id: board.sketchId,
          message: `照片联动图层已选「${checked.name}」。还没有照片，拍一张或上传一张就进这一层`,
        };
      }
      const link = await putPhotoIntoSketch(ctx, current.id, "link", checked.id);
      ctx.invalidateQueries();
      return {
        photo_link_layer_id: checked.id, layer_name: checked.name, link,
        sketch_id: (await ensureBoard(ctx)).sketchId,
        message: link.message
          ? `照片联动图层已选「${checked.name}」。${link.message}`
          : `照片联动图层已选「${checked.name}」，当前照片已经在这一层里`,
      };
    },
  }),

  putPhotoOnSketch: defineAction({
    description: "把照片直接导到涂画所选图层，不需要确认、不弹窗。默认底图、最底下；照片区联动开关那里可选当前涂画的其他已有图层，layerId 省了用保存的设置，null 是底图。mode trace 是用户自己点「涂画描摹」，所选图层半透明；mode link 是照片联动开着时的新当前照片。其他图层包括底图都保留不动。只换选中的那个图层：选中图层原来有内容，只把那一层旧内容单独放进素材管理临时文件夹（标题带图层名和「联动前」，照片冻结，默认 7 天），不把整幅涂画扔进去；其他图层包括底图都留在原作品里，原作品点撤销也能退回。同一张照片已经在目标层时保留那一层笔画。联动开关关着也能手动描摹；mode link 时开关若已关就不联动。",
    request: z.object({
      id: z.number().int().positive(),
      mode: z.enum(["link", "trace"]).default("trace"),
      layerId: z.string().max(80).nullable().optional(),
    }),
    response: z.object({ link: photoLinkResultSchema, sketch_id: z.number().nullable() }),
    async handler(ctx, args) {
      const photo = await drawingById(ctx, args.id);
      if (!photo || !photoDoc(photo)) throw new Error("这张照片没找到。");
      const board = await ensureBoard(ctx);
      if (args.mode === "link" && !board.photoLink) {
        return {
          link: photoLinkResult((await ensureTempFolder(ctx)).retentionDays, {
            message: "照片联动已经关了，这次没有联动，涂画原来的内容一点没动。",
          }),
          sketch_id: board.sketchId,
        };
      }
      const link = await putPhotoIntoSketch(ctx, args.id, args.mode, args.layerId);
      return { link, sketch_id: (await ensureBoard(ctx)).sketchId };
    },
  }),

  getCurrentPhoto: defineAction({
    description: "Sunny 在聊天里被请来改照片时先调用它：取出照片区当前照片的标题、编辑状态（尺寸、原格式、手动编辑记录）和照片下面提示词框里的 prompt（用户或 Muse 最后写的那句，两边都能看能改）；includeImage:true 时带当前图的 imageBase64，解码存成本地文件就能看图改图，改完用 saveSunnyPhoto 写回新版，只想改提示词框里的文字用 setPhotoPrompt。",
    request: z.object({ includeImage: z.boolean().default(false), id: z.number().int().positive().optional() }),
    response: z.object({
      photo: photoSummarySchema.nullable(),
      // 照片下面提示词框里的那句，和 document.sunnyRequest 同一份。
      prompt: z.string(),
      format: z.string(),
      imageBase64: z.string().nullable(),
      mimeType: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const row = await drawingById(ctx, args.id ?? state.photoId);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) return { photo: null, prompt: "", format: FORMAT, imageBase64: null, mimeType: null };
      const db = ctx.db<typeof schema>();
      const [image] = args.includeImage
        ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, row.id)).limit(1)
        : [];
      return {
        photo: await photoSummary(ctx, row), prompt: doc.sunnyRequest ?? "", format: FORMAT,
        imageBase64: image?.imageBase64 ?? null, mimeType: image?.mimeType ?? null,
      };
    },
  }),

  setPhotoPrompt: defineAction({
    description: "写照片区照片下面那个提示词框：针对这张照片怎么改的一句话，用户在框里打字和 Muse 在聊天里被请来放内容进去、改用户写的那句，走的都是这里，同一份文字两边都能看到、都能修改（用户那边几秒内自动更新，正在打的字不会被顶掉）。id 省了就是当前照片，prompt 传空字符串是清空；只改框里的文字，不开始改图、不动照片本身——要按这句真改图，先 getCurrentPhoto 读图、改好用 saveSunnyPhoto 写回，或者用户点「让 Muse 按这句改」。",
    request: z.object({
      id: z.number().int().positive().optional(),
      prompt: z.string().max(500),
    }),
    response: z.object({ id: z.number(), prompt: z.string(), prompt_at: z.number() }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const row = await drawingById(ctx, args.id ?? state.photoId);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("这张照片没找到。");
      // Prompt only: updatedAt stays put, so typing never reloads the
      // picture, reorders the versions, or restarts the folder retention.
      const promptAt = Date.now();
      await ctx.db<typeof schema>().update(schema.drawings)
        .set({ document: JSON.stringify({ ...doc, sunnyRequest: args.prompt, sunnyRequestAt: promptAt }) })
        .where(eq(schema.drawings.id, row.id));
      ctx.invalidateQueries();
      return { id: row.id, prompt: args.prompt, prompt_at: promptAt };
    },
  }),

  uploadPhoto: defineAction({
    description: "存一张新图片作品：照片区手机拍照/相册上传默认打开，涂画导入、涂画抓取和 Sunny 口述抓取传 openInPhoto:false 就不抢照片区当前照片；PNG、JPG/JPEG/JFIF、WebP、GIF 第一帧、BMP、SVG、AVIF、ICO 和浏览器能解的 HEIC/HEIF/TIFF 都在客户端转成 JPEG/PNG 再存，原格式记在 document 里，进临时文件夹、底图引用中的原图不自动删。",
    request: z.object({
      title: z.string().trim().min(1).max(80),
      document: z.string().min(2).max(50_000),
      imageBase64: z.string().min(100).max(20_000_000),
      mimeType: photoMimeSchema,
      // 涂画导入/抓取只存图片作品，不把照片区当前照片换掉。
      openInPhoto: z.boolean().default(true),
    }),
    response: z.object({ photo: photoSummarySchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      checkPhotoDocument(args.document);
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [inserted] = await db.insert(schema.drawings)
        // Phone shots and uploads alike start in the 临时文件夹 (7 days by default).
        .values({ title: args.title, document: args.document, folderId: (await ensureTempFolder(ctx)).id, tags: "[]", createdAt: now, updatedAt: now })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("照片没存上，请再试一次。");
      await storePhotoImage(ctx, inserted.id, args.imageBase64, args.mimeType);
      if (args.openInPhoto) await patchBoard(ctx, { photoId: inserted.id });
      // 涂画导入/抓取 (openInPhoto:false) place their own layer and are
      // never linkage; a shot or upload links only with the switch on.
      const link = args.openInPhoto ? await linkCurrentPhoto(ctx, inserted.id) : await quietPhotoLink(ctx);
      ctx.invalidateQueries();
      const row = await drawingById(ctx, inserted.id);
      if (!row) throw new Error("照片没存上，请再试一次。");
      return { photo: await photoSummary(ctx, row), link };
    },
  }),

  autosavePhoto: defineAction({
    description: "照片区实时自动保存：每次裁剪、旋转、翻转、调亮度对比度饱和度、滤镜、马赛克/模糊、撤销/重做后（画线、形状、文字、橡皮在涂画区，不在照片区重复），把当前图和编辑状态存回服务端，Sunny 随时读到的是最新样子。",
    request: z.object({
      id: z.number().int().positive(),
      document: z.string().min(2).max(50_000),
      imageBase64: z.string().min(100).max(20_000_000).optional(),
      mimeType: photoMimeSchema.optional(),
      // A real edit (not a plain re-save): snapshot the picture it replaces.
      commit: z.boolean().optional(),
    }),
    response: z.object({ id: z.number(), saved_at: z.string(), history: historyCountsSchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const incoming = checkPhotoDocument(args.document);
      const row = await drawingById(ctx, args.id);
      const before = row ? photoDoc(row) : null;
      if (!row || !before) throw new Error("这张照片没找到。");
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // Before the bytes change: off freezes this photo out of every
      // sketch, on links it over first if it was not in the open sketch.
      const link = args.imageBase64 ? await beforePhotoRewrite(ctx, args.id) : await quietPhotoLink(ctx);
      let history = await undoHistoryOf(ctx, args.id);
      if (args.commit && args.imageBase64) {
        const snapshot = await currentPhotoSnapshot(ctx, args.id, before);
        if (snapshot) {
          history = trimHistory([...history.past, snapshot], [], PHOTO_HISTORY_STEPS, 8_000_000);
          await storeUndoHistory(ctx, args.id, history);
        }
      }
      // The prompt box has its own action (setPhotoPrompt, user and Muse
      // alike): an image autosave carrying a stale copy must not undo
      // whichever of them wrote in the box last.
      const document = JSON.stringify({
        ...incoming,
        sunnyRequest: before.sunnyRequest ?? incoming.sunnyRequest ?? "",
        sunnyRequestAt: before.sunnyRequestAt ?? incoming.sunnyRequestAt,
      });
      await db.update(schema.drawings).set({ document, updatedAt: now, trashedAt: null })
        .where(eq(schema.drawings.id, args.id));
      if (args.imageBase64 && args.mimeType) await storePhotoImage(ctx, args.id, args.imageBase64, args.mimeType);
      await patchBoard(ctx, { photoId: args.id });
      return { id: args.id, saved_at: now.toISOString(), history: countsOf(history), link };
    },
  }),

  photoHistoryStep: defineAction({
    description: "照片区撤销/重做一步：历史快照存在服务端（最近 12 步），刷新、重开、切去聊天再回来都还在；当前图换成那一步的样子，另一边记下换走的这张。",
    request: z.object({ id: z.number().int().positive(), dir: z.enum(["undo", "redo"]) }),
    response: z.object({ ok: z.boolean(), saved_at: z.string(), history: historyCountsSchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("这张照片没找到。");
      const h = await undoHistoryOf(ctx, args.id);
      const target = photoSnapshotOf(args.dir === "undo" ? h.past[h.past.length - 1] : h.future[0]);
      const current = await currentPhotoSnapshot(ctx, args.id, doc);
      if (!target || !current) return { ok: false, saved_at: row.updatedAt.toISOString(), history: countsOf(h), link: await quietPhotoLink(ctx) };
      const link = await beforePhotoRewrite(ctx, args.id);
      const next = trimHistory(
        args.dir === "undo" ? h.past.slice(0, -1) : [...h.past, current],
        args.dir === "undo" ? [current, ...h.future] : h.future.slice(1),
        PHOTO_HISTORY_STEPS, 8_000_000,
      );
      await storeUndoHistory(ctx, args.id, next);
      const now = new Date();
      const nextDoc: PhotoDoc = {
        ...doc,
        width: target.width || doc.width, height: target.height || doc.height,
        editLog: [...(doc.editLog ?? []).slice(-39), args.dir === "undo" ? "撤销" : "重做"],
      };
      await ctx.db<typeof schema>().update(schema.drawings)
        .set({ document: JSON.stringify(nextDoc), updatedAt: now })
        .where(eq(schema.drawings.id, args.id));
      await storePhotoImage(ctx, args.id, target.imageBase64, target.mimeType);
      await patchBoard(ctx, { photoId: args.id });
      return { ok: true, saved_at: now.toISOString(), history: countsOf(next), link };
    },
  }),

  openPhoto: defineAction({
    description: "把某张照片或某个版本打开到照片区；已经删进临时文件夹垃圾桶的，打开就是把那张找回（比如后面拍的还不如第一张）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ photo: photoSummarySchema, link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      if (!found || !photoDoc(found)) throw new Error("这张照片没找到。");
      const row = await restoreRow(ctx, found);
      await patchBoard(ctx, { photoId: args.id });
      const link = await linkCurrentPhoto(ctx, args.id);
      ctx.invalidateQueries();
      return { photo: await photoSummary(ctx, row), link };
    },
  }),

  requestPhotoEdit: defineAction({
    description: "把一句改图要求发给 Sunny 后台：Sunny 读当前照片、按要求改图，再用 saveSunnyPhoto 写回新版显示在照片区；用户也可以直接在聊天里说话提要求。",
    request: z.object({
      id: z.number().int().positive(),
      prompt: z.string().trim().min(1, "先写一句想怎么改").max(500),
    }),
    response: z.object({ ok: z.boolean(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      const doc = row ? photoDoc(row) : null;
      if (!row || !doc) throw new Error("这张照片没找到。");
      const db = ctx.db<typeof schema>();
      const pending: PhotoDoc = { ...doc, sunnyRequest: args.prompt, sunnyRequestAt: Date.now(), sunnyStatus: "pending", sunnyError: "" };
      await db.update(schema.drawings).set({ document: JSON.stringify(pending), updatedAt: new Date() })
        .where(eq(schema.drawings.id, args.id));
      const task = await ctx.agent.spawnTask(
        `小卓画板（slug: tu-hua-ban）照片区的改图任务，照片 id=${args.id}，用户要求：${args.prompt}。` +
          `先调用该空间的 getCurrentPhoto 动作（参数 {"id": ${args.id}, "includeImage": true}），把 imageBase64 解码存成本地图片文件并看清这张照片。` +
          "按用户要求编辑这张照片本身：能用确定性图片处理（裁剪、调色、模糊、拼贴等）就用代码做，需要生成式改图（去掉路人、换背景、补画面等）就用图片生成/编辑工具以原图为输入改；" +
          "没让改的地方尽量保持原样，不要换成另一张无关的图。" +
          `成功后调用 saveSunnyPhoto：sourceId=${args.id}，title 起个简短中文名，note 一句话说改了什么，imageBase64 传 {"$file": "<改好的图片文件路径>"}，mimeType 按文件填 image/jpeg 或 image/png。` +
          `如果实在改不了，也调用 saveSunnyPhoto，传 sourceId=${args.id} 和一句中文 error 说明原因，不要静默失败。`,
        { expectsAction: "saveSunnyPhoto", dedupeKey: `photo-edit-${args.id}-${Date.now()}` },
      );
      if (!task.ok) {
        const failed: PhotoDoc = { ...pending, sunnyStatus: "failed", sunnyError: "改图任务没发出去，请再试一次。" };
        await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries();
        return { ok: false, status: "failed" };
      }
      ctx.invalidateQueries();
      return { ok: true, status: "pending" };
    },
  }),

  saveSunnyPhoto: defineAction({
    description: "Sunny 改完照片后写回小卓画板：sourceId 填原照片 id，imageBase64 可传 $file 文件路径（JPEG/PNG/WebP），新版自动打开显示在照片区、原图不动；照片和涂画联动开着时新版会导到涂画，进照片区开关那里选的图层（默认底图），不需要确认、不弹窗；只换选中的那个图层，其他图层包括底图都保留不动；那一层原来有内容，只把那一层旧内容单独放进临时文件夹。关着（默认）涂画一点不动；改不了时只传 sourceId 和一句中文 error，照片区会显示原因。",
    request: z.object({
      sourceId: z.number().int().positive(),
      title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(),
      imageBase64: z.string().max(24_000_000).optional(),
      mimeType: photoMimeSchema.optional(),
      width: z.number().int().min(0).max(20000).optional(),
      height: z.number().int().min(0).max(20000).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string(), link: photoLinkResultSchema }),
    async handler(ctx, args) {
      const source = await drawingById(ctx, args.sourceId);
      const sourceDoc = source ? photoDoc(source) : null;
      if (!source || !sourceDoc) throw new Error("原照片没找到。");
      const db = ctx.db<typeof schema>();
      if (!args.imageBase64) {
        const failed: PhotoDoc = {
          ...sourceDoc, sunnyStatus: "failed",
          sunnyError: args.error?.trim() || "Sunny 这次没改出来，原图还在，可以换个说法再试。",
        };
        await db.update(schema.drawings).set({ document: JSON.stringify(failed), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.sourceId));
        ctx.invalidateQueries();
        return { id: args.sourceId, status: "failed", link: await quietPhotoLink(ctx) };
      }
      const mimeType = args.mimeType ?? "image/jpeg";
      const now = new Date();
      const doc: PhotoDoc = {
        kind: "photo",
        width: args.width ?? 0, height: args.height ?? 0,
        originalName: sourceDoc.originalName, originalFormat: sourceDoc.originalFormat,
        storedFormat: mimeType === "image/png" ? "PNG" : mimeType === "image/webp" ? "WebP" : "JPEG",
        editLog: [...(sourceDoc.editLog ?? []), sourceDoc.sunnyRequest ? `Sunny 改图：${sourceDoc.sunnyRequest}` : "Sunny 改图"],
        sunnyRequest: sourceDoc.sunnyRequest ?? "", sunnyRequestAt: sourceDoc.sunnyRequestAt, sunnyStatus: "idle", sunnyError: "",
      };
      const [inserted] = await db.insert(schema.drawings)
        .values({
          title: args.title?.trim() || `${source.title} · Sunny 改后版`.slice(0, 80),
          document: JSON.stringify(doc), origin: "sunny", sourceId: args.sourceId,
          ...(await placeForNewWork(ctx, source)),
          note: args.note?.trim() || null, createdAt: now, updatedAt: now,
        })
        .returning({ id: schema.drawings.id });
      if (!inserted) throw new Error("改后版没存上。");
      await storePhotoImage(ctx, inserted.id, args.imageBase64, mimeType);
      // The source is no longer waiting.
      await db.update(schema.drawings)
        .set({ document: JSON.stringify({ ...sourceDoc, sunnyStatus: "idle", sunnyError: "" }) })
        .where(eq(schema.drawings.id, args.sourceId));
      await patchBoard(ctx, { photoId: inserted.id });
      const link = await linkCurrentPhoto(ctx, inserted.id);
      ctx.invalidateQueries();
      return { id: inserted.id, status: "done", link };
    },
  }),

  getAudioState: defineAction({
    description: "取出音频区最上面的声音列表、列表里选中的那个文件和音色包：原始录音/上传原文件、每次处理后的、新生成的和找来的各是一条、互不覆盖（document.soundKind 标 original/processed/generated/free，处理后的带 derivedFromTitle/processLabel），多选一只能选一个（current），下面全部功能都对选中的这个文件操作。voice_packs 是已经做好的音色包（素材管理音频区「音色」子文件夹里的独立文件，原声删了也能用），selected_voice_pack_id 是当前选中的音色包；念文字直接选一个音色包用 requestVoicePackSpeech，不用每次从音频文件提取。",
    request: z.object({}),
    response: z.object({
      current: audioSummarySchema.nullable(), audios: z.array(audioSummarySchema),
      generation_settings: audioGenerationSchema,
      voice_packs: z.array(voicePackSummarySchema),
      selected_voice_pack_id: z.number().nullable(),
    }),
    async handler(ctx) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      // Audio rows only (not the newest 250 drawings of every kind, which
      // could push an older original out of its own list), newest made
      // first so a just-processed or just-generated file is on top.
      const rows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"audio"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
        .filter((r) => audioDoc(r));
      const audios = await Promise.all(rows.map((r) => audioSummary(ctx, r)));
      // 音色包 wherever the user has filed them (they start in the 音频区
      // 音色 subfolder; moving one to a project folder must not make it
      // vanish from the pack list), only the bin hides a pack.
      const packRows = (await db.select().from(schema.drawings)
        .where(and(like(schema.drawings.document, '%"kind":"voicepack"%'), isNull(schema.drawings.trashedAt)))
        .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
        .filter((r) => voicePackDoc(r));
      const packs = await Promise.all(packRows.map((r) => voicePackSummary(ctx, r)));
      const pickedPack = selectedVoicePackId(state.settings);
      return {
        current: audios.find((a) => a.id === state.audioId) ?? audios[0] ?? null, audios,
        generation_settings: audioGenerationSettings(state.settings),
        voice_packs: packs,
        selected_voice_pack_id: packs.some((v) => v.id === pickedPack) ? pickedPack : packs[0]?.id ?? null,
      };
    },
  }),
  setAudioGenerationSettings: defineAction({
    description: "记住音频区设置图标里选的生成方式：音乐生成方案、音效生成方案（都可多选、至少一个）和「配合选中的声音」（with_recording，默认勾上、可去掉：勾着时按声音列表里选中的那个文件来配），存在共享设置里各设备一样，之后点生成就按勾选的来。",
    request: audioGenerationSchema.extend({
      music: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral"])).min(1).max(6),
      sfx: z.array(z.enum(["realistic", "retro", "cartoon", "ui", "cinematic"])).min(1).max(5),
    }),
    response: z.object({ generation_settings: audioGenerationSchema }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const next = { music: [...new Set(args.music)], sfx: [...new Set(args.sfx)], with_recording: args.with_recording };
      await patchBoard(ctx, { settings: mergedSettings(state.settings, { audioGeneration: next }) });
      ctx.invalidateQueries();
      return { generation_settings: next };
    },
  }),
  getCurrentAudio: defineAction({
    description: "Sunny 在聊天里被请来处理音频时先调用它：不传 id 就是声音列表里选中的那个文件（多选一，下面功能都对它操作），includeAudio:true 带它的 audioBase64，解码到云机本地文件后用 FFmpeg 等开源工具剪切、拼接、混音、降噪、均衡、变速、转码、转文字、去背景音/人声分离、变调（男声变女声等），或在本人已同意时提取本人/家人音色念指定文字（不得冒充他人），改完用 saveSunnyAudio 写回——处理后的另存一条进声音列表，原始文件原样留着、绝不覆盖，用户想换种处理就选回原始文件再来。",
    request: z.object({ includeAudio: z.boolean().default(false), id: z.number().int().positive().optional() }),
    response: z.object({ audio: audioSummarySchema.nullable(), audioBase64: z.string().nullable(), mimeType: z.string().nullable() }),
    async handler(ctx, args) {
      const state = await ensureBoard(ctx);
      const db = ctx.db<typeof schema>();
      let row = await drawingById(ctx, args.id ?? state.audioId);
      // No pick recorded yet: the list shows its newest file picked, so
      // chat works on that same one rather than on nothing.
      if (args.id == null && (!row || row.trashedAt || !audioDoc(row))) {
        row = (await db.select().from(schema.drawings)
          .where(and(like(schema.drawings.document, '%"kind":"audio"%'), isNull(schema.drawings.trashedAt)))
          .orderBy(desc(schema.drawings.createdAt), desc(schema.drawings.id)))
          .find((r) => audioDoc(r)) ?? null;
      }
      if (!row || !audioDoc(row)) return { audio: null, audioBase64: null, mimeType: null };
      const [f] = args.includeAudio
        ? await db.select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1) : [];
      return { audio: await audioSummary(ctx, row), audioBase64: f?.audioBase64 ?? null, mimeType: f?.mimeType ?? null };
    },
  }),
  uploadAudio: defineAction({
    description: "音频区上传音频文件（MP3/WAV/M4A/AAC/OGG/FLAC/WebM 等）或录音，作为一条原始文件进声音列表并选中它，之后任何处理都另存新条、绝不覆盖这份原始数据；录音和上传都先放素材管理临时文件夹、默认 7 天后删除，只有用户明确移到项目/自建文件夹或收藏才永久。",
    request: z.object({
      title: z.string().trim().min(1).max(80), document: z.string().min(2).max(100_000),
      audioBase64: z.string().min(100).max(90_000_000), mimeType: z.string().max(80),
    }),
    response: z.object({ audio: audioSummarySchema }),
    async handler(ctx, args) {
      const doc: AudioDoc = { ...checkAudioDocument(args.document), soundKind: "original" };
      const db = ctx.db<typeof schema>(); const now = new Date();
      const [ins] = await db.insert(schema.drawings)
        .values({ title: args.title, document: JSON.stringify(doc), folderId: (await ensureTempFolder(ctx)).id, tags: "[]", createdAt: now, updatedAt: now })
        .returning({ id: schema.drawings.id });
      if (!ins) throw new Error("音频没存上，请再试一次。");
      await storeAudio(ctx, ins.id, doc, args.audioBase64, args.mimeType);
      await patchBoard(ctx, { audioId: ins.id }); ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("音频没存上，请再试一次。");
      return { audio: await audioSummary(ctx, row) };
    },
  }),
  autosaveAudio: defineAction({
    description: "音频区自己编辑（剪切、拼接、音量、变速、淡入淡出、降噪、均衡、混音）后保存：绝不覆盖选中的文件——处理后的另存成声音列表里新的一项（WAV，标明由哪个文件处理、做了什么），新项不自动选中、选中的还是被改的那个文件（选中哪项由用户点圆圈控制），原始录音/上传原文件和之前每一次处理都原样留着，想换种处理就选回原始文件再来。只传 document 不传音频时只更新这条的编辑状态，声音本身不动。",
    request: z.object({
      id: z.number().int().positive(), document: z.string().min(2).max(100_000),
      label: z.string().trim().max(60).optional(),
      audioBase64: z.string().min(100).max(120_000_000).optional(), mimeType: z.string().max(80).optional(),
    }),
    response: z.object({ id: z.number(), title: z.string(), saved_at: z.string() }),
    async handler(ctx, args) {
      const doc = checkAudioDocument(args.document);
      const row = await drawingById(ctx, args.id);
      const stored = row ? audioDoc(row) : null;
      if (!row || !stored) throw new Error("这段音频没找到。");
      const db = ctx.db<typeof schema>(); const now = new Date();
      if (!args.audioBase64 || !args.mimeType) {
        // Editing state only: the sound bytes and their key stay put.
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, audioBlobKey: stored.audioBlobKey }), updatedAt: now, trashedAt: null })
          .where(eq(schema.drawings.id, args.id));
        await patchBoard(ctx, { audioId: args.id });
        return { id: args.id, title: row.title, saved_at: now.toISOString() };
      }
      // A manual edit used to overwrite the open file's bytes, so the
      // original recording was gone the first time it was trimmed. Now
      // every edit is its own row in the 声音列表, like a Muse version.
      const label = args.label?.trim() || "自己编辑";
      const siblings = await db.select().from(schema.drawings).where(eq(schema.drawings.sourceId, args.id));
      const nth = siblings.filter((r) => audioDoc(r)?.processLabel === label).length + 1;
      const suffix = ` · ${label}${nth > 1 ? ` ${nth}` : ""}`;
      const title = `${row.title.slice(0, Math.max(4, 80 - suffix.length))}${suffix}`;
      const next: AudioDoc = {
        ...doc, soundKind: "processed", derivedFromTitle: row.title, processLabel: label,
        sunnyStatus: "idle", sunnyError: "",
        // The processed file is not itself a scheme generation, so it
        // must not show up in 方案对比 as another copy of that scheme.
        generationScheme: undefined, generationSchemeLabel: undefined,
        generationPrompt: undefined, generationKind: undefined, generationRecordingId: undefined,
        audioBlobKey: undefined,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title, document: JSON.stringify(next), origin: "user", sourceId: args.id,
        ...(await placeForNewWork(ctx, row)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("处理后的没存上，原文件还在，请再试一次。");
      await storeAudio(ctx, ins.id, next, args.audioBase64, args.mimeType);
      // The new row is NOT picked for the user: the pick stays on the
      // file that was edited (pinned explicitly, so a stale/null pick
      // can never make the newest row look selected). Tapping the new
      // row's circle is the user's call.
      await patchBoard(ctx, { audioId: args.id }); ctx.invalidateQueries();
      return { id: ins.id, title, saved_at: now.toISOString() };
    },
  }),
  openAudio: defineAction({
    description: "在声音列表里选中这个文件（多选一，只能选一个）：之后下面全部功能——播放波形、让 Muse 处理、人声分离/变调/音色、自己编辑、生成时配合的声音、下载——都对选中的这个文件操作。已经删进临时文件夹垃圾桶的，选中打开就是找回。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ audio: audioSummarySchema }),
    async handler(ctx, args) {
      const found = await drawingById(ctx, args.id);
      if (!found || !audioDoc(found)) throw new Error("这段音频没找到。");
      const row = await restoreRow(ctx, found);
      await patchBoard(ctx, { audioId: args.id }); ctx.invalidateQueries();
      return { audio: await audioSummary(ctx, row) };
    },
  }),
  requestAudioEdit: defineAction({
    description: "把一句音频处理要求发给 Sunny 在云机处理（剪切拼接、降噪、均衡、混音、变速、转文字、转码、给视频配音、去背景音/人声分离、变调如男声变女声、本人同意后的音色提取与念文字），处理完另存成声音列表里新的一项（不自动选中，用户点它前面的圆圈才选中播放），选中的原文件原样留着、绝不覆盖；用户也可以直接在聊天里说话提要求。",
    request: z.object({ id: z.number().int().positive(), prompt: z.string().trim().min(1, "先写一句想怎么处理").max(500) }),
    response: z.object({ ok: z.boolean(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("这段音频没找到。");
      const db = ctx.db<typeof schema>();
      const pending: AudioDoc = { ...doc, sunnyRequest: args.prompt, sunnyStatus: "pending", sunnyError: "" };
      await db.update(schema.drawings).set({ document: JSON.stringify(pending), updatedAt: new Date() }).where(eq(schema.drawings.id, args.id));
      const task = await ctx.agent.spawnTask(
        `小卓画板（slug: tu-hua-ban）音频区的处理任务，音频 id=${args.id}，用户要求：${args.prompt}。` +
        `先调用 getCurrentAudio（{"id": ${args.id}, "includeAudio": true}），把 audioBase64 解码存到云机本地文件。` +
        "在云机上用开源工具处理（优先 FFmpeg：剪切、拼接、音量、变速、淡入淡出、降噪、均衡、混音、转码；转文字用可用的语音转写工具；给视频配音时先用 getVideoState 找到视频，再把音频合进视频并用 saveLiveClip 写回视频区，同时把用到的音频版写回音频区）。" +
        "去背景音/人声分离用 Demucs 等开源分离工具（装不上或跑不动就如实报错，不要拿简单滤波冒充分离结果）；变调用 FFmpeg rubberband 等保持语速、听得清（男声变女声约升 4-6 个半音并适当调整共振，女声变男声反之，用户说了幅度就按用户说的）。" +
        "音色提取/合成只做用户本人或家人、且要求里明确写了声音本人已同意的情况；没写同意、或要冒充真人/名人/骗人，直接用 error 说明不做。云机上没有能用的音色合成工具、或录音太短太吵做不出来，就如实 error，绝不拿通用语音或别人的声音冒充这个音色。合成好的 note 里写明是经同意的音色合成。" +
        "保留出处合规：只用工具本身，不照搬任何网站界面或代码。处理完用 ffprobe 核对文件真能播放、时长真实再写回。原文件绝不覆盖：saveSunnyAudio 会把处理后的另存成声音列表里新的一项且不自动选中（选中哪项由用户控制），原始数据和以前每一次处理都留着，用户可能选回原始文件换种处理再试。" +
        `成功后调用 saveSunnyAudio：sourceId=${args.id}，title 简短中文名，note 一句话说做了什么，audioBase64 传 {"$file": "<处理好的音频路径>"}，mimeType 和 duration 按实际填；转文字时把全文放 transcript，纯转文字不要带新音频（全文显示在音频区处理模块下面的文字区域，不进声音列表）。` +
        `改不了也调用 saveSunnyAudio，传 sourceId=${args.id} 和一句中文 error，不要静默失败。`,
        { expectsAction: "saveSunnyAudio", dedupeKey: `audio-edit-${args.id}-${Date.now()}` },
      );
      if (!task.ok) {
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...pending, sunnyStatus: "failed", sunnyError: "处理任务没发出去，请再试一次。" }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { ok: false, status: "failed" };
      }
      ctx.invalidateQueries(); return { ok: true, status: "pending" };
    },
  }),
  saveSunnyAudio: defineAction({
    description: "Sunny 处理完音频后写回小卓画板：sourceId 填被处理的那个文件 id，audioBase64 可传 $file 路径，处理后的另存成声音列表里新的一项，新项不自动选中、选中的还是原来那个（选中哪项由用户点圆圈控制，想听新的点它前面的圆圈），原始数据和以前每一次处理都原样留着、绝不覆盖；转文字只传 transcript 就行，全文存回被转的那个文件、显示在音频区处理模块下面的文字区域，不进声音列表；失败只传一句中文 error。",
    request: z.object({
      sourceId: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), audioBase64: z.string().max(120_000_000).optional(),
      mimeType: z.string().max(80).optional(), duration: z.number().min(0).max(86400).optional(),
      storedFormat: z.string().max(20).optional(), transcript: z.string().max(50_000).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const source = await drawingById(ctx, args.sourceId); const sd = source ? audioDoc(source) : null;
      if (!source || !sd) throw new Error("原音频没找到。");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        const next: AudioDoc = args.transcript
          ? { ...sd, transcript: args.transcript, sunnyStatus: "idle", sunnyError: "" }
          : { ...sd, sunnyStatus: "failed", sunnyError: args.error?.trim() || "Sunny 这次没处理出来，原音频还在，可以换个说法再试。" };
        await db.update(schema.drawings).set({ document: JSON.stringify(next), updatedAt: new Date() }).where(eq(schema.drawings.id, args.sourceId));
        ctx.invalidateQueries(); return { id: args.sourceId, status: args.transcript ? "done" : "failed" };
      }
      const now = new Date();
      const doc: AudioDoc = {
        kind: "audio", duration: args.duration ?? sd.duration, originalName: sd.originalName,
        originalFormat: sd.originalFormat, storedFormat: args.storedFormat ?? "MP3",
        editLog: [...(sd.editLog ?? []), sd.sunnyRequest ? `Sunny 处理：${sd.sunnyRequest}` : "Sunny 处理"],
        transcript: args.transcript ?? sd.transcript ?? "", sunnyRequest: sd.sunnyRequest ?? "",
        sunnyStatus: "idle", sunnyError: "", sourceNote: sd.sourceNote ?? "",
        soundKind: "processed", derivedFromTitle: source.title,
        processLabel: sd.sunnyRequest ? `Muse 处理：${sd.sunnyRequest}`.slice(0, 120) : "Muse 处理",
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title?.trim() || `${source.title} · Sunny 处理版`.slice(0, 80),
        document: JSON.stringify(doc), origin: "sunny", sourceId: args.sourceId,
        ...(await placeForNewWork(ctx, source)),
        note: args.note?.trim() || null, createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("处理版没存上。");
      await storeAudio(ctx, ins.id, doc, args.audioBase64, args.mimeType ?? "audio/mpeg");
      // A transcript that came back with new audio still belongs to
      // the picked source too: the 文字区域 under the processing
      // module reads the picked file, and the new row is not picked.
      await db.update(schema.drawings)
        .set({ document: JSON.stringify({ ...sd, ...(args.transcript ? { transcript: args.transcript } : {}), sunnyStatus: "idle", sunnyError: "" }), updatedAt: new Date() })
        .where(eq(schema.drawings.id, args.sourceId));
      // The new row is NOT picked for the user: whatever they had
      // picked stays picked. Only a pick pointing at nothing usable is
      // pinned back to the source, so the newest row never looks
      // selected by fallback.
      const picked = await drawingById(ctx, (await ensureBoard(ctx)).audioId);
      if (!picked || picked.trashedAt || !audioDoc(picked)) await patchBoard(ctx, { audioId: args.sourceId });
      ctx.invalidateQueries();
      return { id: ins.id, status: "done" };
    },
  }),

  requestGameAudio: defineAction({
    description: "用户描述需要的游戏音效或音乐：Sunny 在云机马上合成生成，或上网找明确免费可商用的音频并注明来源和许可，结果各是一条进声音列表可试听下载。生成方式在音频区「找免费可商用」右边的小设置图标里选（音乐：melody 旋律合成、chiptune 8-bit 芯片音、piano 钢琴式、ambient 环境氛围、electronic 电子节奏、orchestral 管弦式编排；音效：realistic 写实合成、retro 8-bit 复古、cartoon 卡通夸张、ui 界面提示音、cinematic 电影感；都可多选），选几个就按同一描述独立生成几段、互不覆盖，用户在音频区「方案对比」里逐段试听挑合要求的。不传 schemes 就按设置里勾选的方案来。设置里还有「配合选中的声音」，默认勾上、可去掉：勾着时，生成音效、生成音乐、找免费可商用都按声音列表里选中的那个文件（selectedId，不传就是列表当前选中的）的时长、音量和内容来配（选中的文件本身不动，描述明说混在一起才混）；没选中能播放的文件就按描述单独做。新生成的每段都是声音列表里新的一条，原始文件和以前处理、生成的都原样留着、互不覆盖，选中不被抢走，用户可以选回原始文件换方案再试。用户也可以直接在聊天里跟 Sunny 描述。",
    request: z.object({
      prompt: z.string().trim().min(1, "先描述想要什么声音").max(500),
      kind: z.enum(["sfx", "music", "free"]),
      schemes: z.array(z.enum(["melody", "chiptune", "piano", "ambient", "electronic", "orchestral", "realistic", "retro", "cartoon", "ui", "cinematic"])).max(6).optional(),
      withRecording: z.boolean().optional(),
      // The one file picked in the 声音列表; omitted means the board's pick.
      selectedId: z.number().int().positive().optional(),
    }),
    response: z.object({ ok: z.boolean(), id: z.number(), ids: z.array(z.number()), status: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const label = args.kind === "sfx" ? "游戏音效" : args.kind === "music" ? "游戏音乐" : "免费可商用音频";
      // One independent row and task per ticked scheme, so the user hears
      // the same description made different ways and keeps every one of
      // them; 免费可商用 stays the single job it always was. No schemes in
      // the call (chat, say) means the ones ticked in the settings sheet.
      const board = await ensureBoard(ctx);
      const stored = audioGenerationSettings(board.settings);
      const chosen: { id: string; label: string; how: string }[] = args.kind === "free" ? []
        : args.kind === "music"
          ? [...new Set((args.schemes ?? []).filter((x): x is MusicScheme => x in MUSIC_SCHEMES).length
              ? (args.schemes ?? []).filter((x): x is MusicScheme => x in MUSIC_SCHEMES) : stored.music)]
              .map((id) => ({ id, ...MUSIC_SCHEMES[id] }))
          : [...new Set((args.schemes ?? []).filter((x): x is SfxScheme => x in SFX_SCHEMES).length
              ? (args.schemes ?? []).filter((x): x is SfxScheme => x in SFX_SCHEMES) : stored.sfx)]
              .map((id) => ({ id, ...SFX_SCHEMES[id] }));
      const schemes: ({ id: string; label: string; how: string } | null)[] = chosen.length ? chosen : [null];
      // 配合选中的声音 (default on): the one file picked in the 声音列表
      // on top — every function below the list works on that file, so
      // generation goes with it too, never with some other recording the
      // user did not pick. No playable pick means the description alone.
      const pickedRow = await drawingById(ctx, args.selectedId ?? board.audioId);
      const selected = (args.withRecording ?? stored.with_recording)
        && pickedRow && !pickedRow.trashedAt && audioDoc(pickedRow)?.audioBlobKey ? pickedRow : null;
      const recordingHow = selected
        ? `配合选中的声音：设置里这一项勾着，用户在声音列表里选中的文件是 id=${selected.id}「${selected.title}」，下面全部功能都对这个文件操作。先调用 getCurrentAudio（{"id": ${selected.id}, "includeAudio": true}）把它解码到云机本地，真分析它再做：ffprobe 看时长，FFmpeg astats/ebur128 看音量，有可用的语音转写工具就转一下看里面说的是什么（转不了就只按时长、音量和用户描述配，不要编它的内容）。这一段要能和选中的声音配合着用：音乐的时长盖得住它（或能循环接上）、音量压在它下面不抢人声、情绪速度和它合得上；音效的长短和音量和它配得上、不盖住它；找免费可商用的也按它的时长和气氛挑。选中的文件本身一点不动、绝不覆盖，生成的是一段能和它一起用的新文件，不要把它混进去，除非用户描述明说混在一起、配到它上面。note 里写明是配合选中的「${selected.title}」做的。`
        : "";
      const place = await placeForNewWork(ctx);
      const ids: number[] = []; let anyOk = false;
      for (const scheme of schemes) {
        const now = new Date();
        const doc: AudioDoc = {
          kind: "audio", duration: 0, editLog: [],
          sunnyRequest: scheme ? `${label}（${scheme.label}方案）：${args.prompt}` : `${label}：${args.prompt}`,
          sunnyStatus: "pending", sunnyError: "", sourceNote: "",
          soundKind: args.kind === "free" ? "free" : "generated",
          ...(scheme && args.kind !== "free"
            ? { generationScheme: scheme.id, generationSchemeLabel: scheme.label, generationPrompt: args.prompt, generationKind: args.kind }
            : {}),
          ...(selected ? { generationRecordingId: selected.id } : {}),
        };
        const [ins] = await db.insert(schema.drawings).values({
          title: (scheme ? `${label}（${scheme.label}）· ${args.prompt}` : `${label} · ${args.prompt}`).slice(0, 80),
          document: JSON.stringify(doc), origin: "sunny", ...place, createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("任务没存上，请再试一次。");
        ids.push(ins.id);
        const how = args.kind === "free" || !scheme
          ? "上网找明确免费且可商用的音频（CC0、CC-BY 或站点明文允许商用的）：必须打开来源页亲自核对许可原文，下载到真实音频文件；sourceNote 写清作品名、作者、来源页完整 URL（逐字复制，不许拼凑或编造）和许可名称，CC-BY 的署名要求也写进去。核对不了许可、下载不到文件、或只有付费/不明来源的，就用 error 如实说明，绝不拿来路不明的音频冒充免费可商用。"
          : `用户在设置里选的生成方案是「${scheme.label}」：${scheme.how}。这是同一描述可能同时生成的几个方案之一，用户要逐段对比听哪个合要求，所以必须真正按这个方案的音色和做法做、和别的方案一听就有区别，不许只换个标题交差。在云机上用可用的开源音频工具，或用 Python 合成波形加 FFmpeg 混音转码实际做出来；` +
            (args.kind === "music"
              ? "情绪、速度、调性按描述，描述没说时长就做约 30 秒、首尾能接上循环，说了就按描述。旋律自己作，不要采样或照搬任何受版权保护的音乐，也不要声称是真人演奏或真实乐器录音。"
              : "做成贴合描述的短声，描述没说时长就按这个声音自然的长度来（一般几秒以内），不要拖成长段；不要采样受版权保护的素材，也不要声称是真实录音。") +
            `sourceNote 写「Muse 在云机按「${scheme.label}」方案合成，可用于你的游戏」。title 里带上方案名「${scheme.label}」，note 一句话说清这个方案听起来是什么样。`;
        const task = await ctx.agent.spawnTask(
          `小卓画板（slug: tu-hua-ban）音频区的${label}任务，占位音频 id=${ins.id}，用户描述：${args.prompt}。` + how + recordingHow +
          "做完用 ffprobe 核对文件真能播放、时长真实；太小或静音的文件不算做成。" +
          `成功后调用 saveGameAudio：id=${ins.id}，title 简短中文名，note 一句话说这是什么声音，sourceNote 按上面要求写，audioBase64 传 {"$file": "<音频文件路径>"}，mimeType、duration、storedFormat 按实际填。` +
          `做不出来也调用 saveGameAudio，传 id=${ins.id} 和一句中文 error 说清原因，不要静默失败。`,
          { expectsAction: "saveGameAudio", dedupeKey: `game-audio-${ins.id}` },
        );
        if (task.ok) anyOk = true;
        else await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: "任务没发出去，请再试一次。" }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, ins.id));
      }
      const first = ids[0];
      if (first == null) throw new Error("任务没存上，请再试一次。");
      // The pick in the list stays where the user put it: the new rows
      // appear in the list and 方案对比, and generating again with other
      // schemes still goes with the same selected sound. Only a board
      // with nothing picked opens the first new one.
      const openRow = await drawingById(ctx, board.audioId);
      if (!openRow || openRow.trashedAt || !audioDoc(openRow)) await patchBoard(ctx, { audioId: first });
      ctx.invalidateQueries();
      return { ok: anyOk, id: first, ids, status: anyOk ? "pending" : "failed" };
    },
  }),
  saveGameAudio: defineAction({
    description: "Sunny 把生成好的游戏音效/音乐、或核对过许可的免费可商用音频写回声音列表的占位行（audioBase64 可传 $file，sourceNote 写来源和许可），马上能试听下载，列表里选中的文件不被抢走；这一行已经有声音时绝不覆盖、另存新的一条。失败只传一句中文 error。",
    request: z.object({
      id: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), sourceNote: z.string().trim().max(1000).optional(),
      audioBase64: z.string().max(120_000_000).optional(), mimeType: z.string().max(80).optional(),
      duration: z.number().min(0).max(86400).optional(), storedFormat: z.string().max(20).optional(),
      error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("这段音频没找到。");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        // A row that already has a sound keeps it, error or not.
        if (!doc.audioBlobKey) await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: args.error?.trim() || "这次没做出来，换个描述再试试。" }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { id: args.id, status: "failed" };
      }
      const next: AudioDoc = {
        ...doc, duration: args.duration ?? 0, storedFormat: args.storedFormat ?? "MP3",
        sourceNote: args.sourceNote?.trim() ?? "", sunnyStatus: "idle", sunnyError: "",
        soundKind: doc.soundKind === "free" ? "free" : "generated",
        editLog: [...(doc.editLog ?? []), doc.sunnyRequest ?? "Sunny 生成"],
      };
      // A scheme generation keeps its scheme in the name whatever title
      // came back, so the对比 rows and the audio list stay tellable apart.
      const wanted = args.title?.trim() || row.title;
      const title = doc.generationSchemeLabel && !wanted.includes(doc.generationSchemeLabel)
        ? `${wanted}（${doc.generationSchemeLabel}）`.slice(0, 80) : wanted;
      // Filling the empty placeholder is the normal path; a row that
      // already holds a sound is never overwritten — the new sound
      // becomes its own row in the list.
      let targetId = args.id;
      if (doc.audioBlobKey) {
        const now = new Date();
        const [ins] = await db.insert(schema.drawings).values({
          title, document: JSON.stringify({ ...next, audioBlobKey: undefined }), origin: "sunny",
          ...(await placeForNewWork(ctx, row)), note: args.note?.trim() || row.note,
          createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("新生成的没存上。");
        targetId = ins.id;
        await storeAudio(ctx, targetId, { ...next, audioBlobKey: undefined }, args.audioBase64, args.mimeType ?? "audio/mpeg");
      } else {
        await db.update(schema.drawings).set({
          title, note: args.note?.trim() || row.note,
          document: JSON.stringify(next), updatedAt: new Date(),
        }).where(eq(schema.drawings.id, args.id));
        await storeAudio(ctx, args.id, next, args.audioBase64, args.mimeType ?? "audio/mpeg");
      }
      if ((await ensureBoard(ctx)).audioId == null) await patchBoard(ctx, { audioId: targetId });
      ctx.invalidateQueries();
      return { id: targetId, status: "done" };
    },
  }),
  createVoicePack: defineAction({
    description: "把选中的声音提取成一个音色包文件，存进素材管理音频区下面的「音色」子文件夹（永久保存，不进临时文件夹）：画板先在浏览器里挑出最清楚的一段人声、清成 24kHz 单声道并量出音高这些特征，几秒就好、不用训练模型；包里封着这段处理过的参考声、量出的特征、录音里说的话（用户写了才有）和同意记录。音色包和原声文件从此独立：原声删掉也能用，之后念文字直接在音频区选一个音色包就行，不用每次从音频文件提取。只做本人或家人的声音、且声音本人已同意（consent 必须为 true），不得冒充真人、名人或拿去骗人。导入下载过的音色包文件也走这个动作。",
    request: z.object({
      name: z.string().trim().min(1, "先给音色包起个名字").max(80),
      sourceTitle: z.string().trim().max(80).default(""),
      referenceText: z.string().trim().max(1000).default(""),
      duration: z.number().min(2.5).max(31),
      sampleRate: z.number().int().min(8000).max(48000),
      features: voicePackFeaturesSchema,
      audioBase64: z.string().min(1000).max(4_500_000),
      mimeType: z.string().max(80),
      consent: z.literal(true),
    }),
    response: z.object({ pack: voicePackSummarySchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>(); const now = new Date();
      const folder = await ensureVoicePackFolder(ctx);
      const doc: VoicePackDoc = {
        kind: "voicepack", duration: args.duration, sampleRate: args.sampleRate,
        sourceTitle: args.sourceTitle, referenceText: args.referenceText,
        consentAt: now.toISOString(), features: args.features,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: args.name, document: JSON.stringify(doc), origin: "user",
        folderId: folder.id, tags: JSON.stringify(["音色包"]),
        note: args.sourceTitle ? `音色包：由《${args.sourceTitle}》提取，原声删了也能选它念文字。` : "音色包：选它就能念文字，不用原声。",
        createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("音色包没存上，请再试一次。");
      // The reference clip's bytes live under the pack's own id, exactly
      // like an audio file's, so 素材管理 copy/move/delete carry the voice.
      await storeAudio(ctx, ins.id, doc as unknown as AudioDoc, args.audioBase64, args.mimeType);
      const board = await ensureBoard(ctx);
      await patchBoard(ctx, { settings: mergedSettings(board.settings, { voicePackId: ins.id }) });
      ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("音色包没存上，请再试一次。");
      return { pack: await voicePackSummary(ctx, row) };
    },
  }),
  selectVoicePack: defineAction({
    description: "在音频区选取一个音色包（多选一，记住选择、各设备一样）：选好以后输入文字就能用这个音色念，不用每次从音频文件提取音色，也不用原声还在。从素材管理音频区「音色」子文件夹点开一个音色包，就是选中它并回到音频区。",
    request: z.object({ id: z.number().int().positive().nullable() }),
    response: z.object({ selected_voice_pack_id: z.number().nullable() }),
    async handler(ctx, args) {
      if (args.id != null) {
        const row = await drawingById(ctx, args.id);
        if (!row || !voicePackDoc(row)) throw new Error("这个音色包没找到。");
        if (row.trashedAt) await restoreRow(ctx, row);
      }
      const board = await ensureBoard(ctx);
      await patchBoard(ctx, { settings: mergedSettings(board.settings, { voicePackId: args.id }) });
      ctx.invalidateQueries();
      return { selected_voice_pack_id: args.id };
    },
  }),
  getVoicePack: defineAction({
    description: "取一个音色包：名字、量出的音高这些特征、参考声里说的话、同意记录，includeAudio:true 带包里封着的参考声 audioBase64（24kHz 单声道 WAV）。Sunny 用音色包念文字时先调用它，把参考声解码到云机本地，再用真正的零样本音色合成工具念；原声文件在不在都一样，音色包是独立的。",
    request: z.object({ id: z.number().int().positive(), includeAudio: z.boolean().default(false) }),
    response: z.object({
      pack: voicePackSummarySchema.nullable(),
      audioBase64: z.string().nullable(), mimeType: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (!row || !voicePackDoc(row)) return { pack: null, audioBase64: null, mimeType: null };
      const [f] = args.includeAudio
        ? await ctx.db<typeof schema>().select().from(schema.audioFiles).where(eq(schema.audioFiles.audioId, row.id)).limit(1) : [];
      return {
        pack: await voicePackSummary(ctx, row),
        audioBase64: f?.audioBase64 ?? null, mimeType: f?.mimeType ?? null,
      };
    },
  }),
  exportVoicePack: defineAction({
    description: "把一个音色包整包取出来下载成一个文件（参考声、量出的特征、参考文字和同意记录都在里面）：下载到本地是备份，以后在音频区「导入音色包」能整包导回来接着用。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      pack: z.object({
        format: z.literal("xiaozhuo-voice-pack"), version: z.literal(1),
        name: z.string(), sourceTitle: z.string(), referenceText: z.string(),
        duration: z.number(), sampleRate: z.number(), consentAt: z.string(),
        features: voicePackFeaturesSchema, mimeType: z.string(), audioBase64: z.string(),
      }),
    }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const d = row ? voicePackDoc(row) : null;
      if (!row || !d) throw new Error("这个音色包没找到。");
      const [f] = await ctx.db<typeof schema>().select().from(schema.audioFiles)
        .where(eq(schema.audioFiles.audioId, row.id)).limit(1);
      if (!f) throw new Error("这个音色包里的参考声没了，导不出来；从声音重新制作一个吧。");
      return {
        pack: {
          format: "xiaozhuo-voice-pack" as const, version: 1 as const,
          name: row.title, sourceTitle: d.sourceTitle, referenceText: d.referenceText,
          duration: d.duration, sampleRate: d.sampleRate, consentAt: d.consentAt,
          features: d.features, mimeType: f.mimeType, audioBase64: f.audioBase64,
        },
      };
    },
  }),
  requestVoicePackSpeech: defineAction({
    description: "用选中的音色包念一段文字：不用原声、不用重新提取，Muse 在云机拿音色包里封着的参考声和特征，用真正的零样本音色合成工具念出来，结果是声音列表里新的一条（不自动选中，选中的文件不动），音色包本身原样留着、可以反复用。制作音色包只要几秒，慢的是这一步合成：云机第一次装合成工具可能要等好一会儿，装好以后再念就快得多；工具装不上或跑不动会如实写清原因，绝不拿通用语音变个调冒充这个音色。只念本人或家人已同意的音色，不得冒充别人骗人。",
    request: z.object({
      packId: z.number().int().positive(),
      text: z.string().trim().min(1, "先写要这个音色念的文字").max(500),
    }),
    response: z.object({ ok: z.boolean(), id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const pack = await drawingById(ctx, args.packId);
      const pd = pack ? voicePackDoc(pack) : null;
      if (!pack || !pd || pack.trashedAt) throw new Error("这个音色包没找到，先在音频区选一个音色包。");
      const db = ctx.db<typeof schema>(); const now = new Date();
      const doc: AudioDoc = {
        kind: "audio", duration: 0, editLog: [],
        sunnyRequest: `音色包「${pack.title}」念文字：「${args.text}」`.slice(0, 500),
        sunnyStatus: "pending", sunnyError: "", sourceNote: "",
        soundKind: "generated", voicePackId: pack.id, voicePackName: pack.title,
        spokenText: args.text,
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: `${pack.title}念：${args.text.slice(0, 24)}`.slice(0, 80),
        document: JSON.stringify(doc), origin: "sunny",
        ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("任务没存上，请再试一次。");
      const task = await ctx.agent.spawnTask(
        `小卓画板（slug: tu-hua-ban）音频区的音色包念文字任务，占位音频 id=${ins.id}，音色包 id=${pack.id}「${pack.title}」。用户已经在音频区选好这个音色包，要它念这段文字：「${args.text}」。` +
        `先调用 getVoicePack（{"id": ${pack.id}, "includeAudio": true}），把包里封着的参考声 audioBase64 解码存到云机本地文件（24kHz 单声道 WAV，约 ${Math.round(pd.duration)} 秒，是制作音色包时从原声里挑出最清楚的一段人声清好的；pack 里还有量出的音高这些特征${pd.referenceText ? `，reference_text 是用户写的参考声里说的话` : "，reference_text 是空的，合成工具需要参考文字时就用可用的语音转写工具把参考声转出来，转不了不要编"}）。原声文件可能已经被用户删掉，不要去找原声，音色包里的参考声就是全部依据。` +
        "这个音色是用户本人或家人的，制作音色包时用户已经勾选声音本人同意这样用（同意时间在 pack.consent_at）；如果要念的文字明显是冒充真人、名人或拿去骗人（比如假装别人借钱、假通知），直接用 error 说明不做。" +
        "合成必须用真正的零样本音色合成（voice cloning）开源工具，拿参考声克隆这个音色来念：先看云机上已经有什么（比如 ~/workspace/xiaozhuo-voice-tools 里上次装好的环境，有就直接复用，不要重装，这就是以后再念快得多的原因），没有就看清云机的内存和磁盘再装一个真能跑中文的（比如 F5-TTS、CosyVoice、OpenVoice 这类，装到 ~/workspace/xiaozhuo-voice-tools 并留着给下次用；第一次装工具加下载模型可能要等好一会儿，这是正常的，不要因为慢就放弃改用假的）。" +
        "绝不许拿通用语音合成（edge-tts、Piper、espeak 这些固定音色）变个调、调个均衡就冒充这个音色包的音色，也不许拿别人的声音冒充。工具装不上、模型下不下来、内存不够跑不动、或参考声太吵太短克隆不出来，就如实 error 写清试了什么、卡在哪一步，让用户知道是云机这边的问题、音色包本身还留着以后能再试。" +
        "文字长就按句子分段合成再用 FFmpeg 接起来，停顿自然；念的是用户给的原文，不要改字、不要加开场白。做完用 ffprobe 核对文件真能播放、时长真实、不是静音。note 里写明是经同意的音色包合成、用的什么工具。" +
        `成功后调用 saveVoicePackSpeech：id=${ins.id}，note 一句话说清，audioBase64 传 {"$file": "<念好的音频路径>"}，mimeType、duration、storedFormat 按实际填。` +
        `做不出来也调用 saveVoicePackSpeech，传 id=${ins.id} 和一句中文 error 说清原因，不要静默失败。`,
        { expectsAction: "saveVoicePackSpeech", dedupeKey: `voice-pack-speech-${ins.id}` },
      );
      if (!task.ok) {
        await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: "念文字的任务没发出去，音色包还留着，请再试一次。" }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, ins.id));
        ctx.invalidateQueries(); return { ok: false, id: ins.id, status: "failed" };
      }
      ctx.invalidateQueries(); return { ok: true, id: ins.id, status: "pending" };
    },
  }),
  saveVoicePackSpeech: defineAction({
    description: "Sunny 用音色包念好文字后写回声音列表的占位行（audioBase64 可传 $file，note 写明经同意的音色包合成和用的工具），马上能试听下载，列表里选中的文件和音色包本身都不动；这一行已经有声音时绝不覆盖、另存新的一条。做不出来只传一句中文 error 写清原因，音色包还留着以后能再试。",
    request: z.object({
      id: z.number().int().positive(), title: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(), audioBase64: z.string().max(120_000_000).optional(),
      mimeType: z.string().max(80).optional(), duration: z.number().min(0).max(86400).optional(),
      storedFormat: z.string().max(20).optional(), error: z.string().trim().max(500).optional(),
    }),
    response: z.object({ id: z.number(), status: z.string() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id); const doc = row ? audioDoc(row) : null;
      if (!row || !doc) throw new Error("这段音频没找到。");
      const db = ctx.db<typeof schema>();
      if (!args.audioBase64) {
        if (!doc.audioBlobKey) await db.update(schema.drawings)
          .set({ document: JSON.stringify({ ...doc, sunnyStatus: "failed", sunnyError: args.error?.trim() || "这次没念出来，音色包还留着，可以再试一次。" }), updatedAt: new Date() })
          .where(eq(schema.drawings.id, args.id));
        ctx.invalidateQueries(); return { id: args.id, status: "failed" };
      }
      const next: AudioDoc = {
        ...doc, duration: args.duration ?? 0, storedFormat: args.storedFormat ?? "MP3",
        sourceNote: doc.voicePackName ? `音色包「${doc.voicePackName}」合成（本人/家人音色，声音本人已同意）` : "",
        sunnyStatus: "idle", sunnyError: "", soundKind: "generated",
        editLog: [...(doc.editLog ?? []), doc.sunnyRequest ?? "音色包念文字"],
      };
      let targetId = args.id;
      if (doc.audioBlobKey) {
        const now = new Date();
        const [ins] = await db.insert(schema.drawings).values({
          title: args.title?.trim() || row.title,
          document: JSON.stringify({ ...next, audioBlobKey: undefined }), origin: "sunny",
          ...(await placeForNewWork(ctx, row)), note: args.note?.trim() || row.note,
          createdAt: now, updatedAt: now,
        }).returning({ id: schema.drawings.id });
        if (!ins) throw new Error("念好的没存上。");
        targetId = ins.id;
        await storeAudio(ctx, targetId, { ...next, audioBlobKey: undefined }, args.audioBase64, args.mimeType ?? "audio/mpeg");
      } else {
        await db.update(schema.drawings).set({
          title: args.title?.trim() || row.title, note: args.note?.trim() || row.note,
          document: JSON.stringify(next), updatedAt: new Date(),
        }).where(eq(schema.drawings.id, args.id));
        await storeAudio(ctx, args.id, next, args.audioBase64, args.mimeType ?? "audio/mpeg");
      }
      ctx.invalidateQueries();
      return { id: targetId, status: "done" };
    },
  }),
  saveLiveFrame: defineAction({
    description: "实时视频区每 1.5 秒截一帧存进素材管理的临时文件夹（默认 7 天后删除）：只保留最近 100 张（约 150 秒），第 101 张进来就删最旧一张，收藏的豁免；不是连续实时流。",
    request: z.object({
      imageBase64: z.string().min(100).max(6_000_000), mimeType: z.enum(["image/jpeg", "image/png"]),
      title: z.string().trim().min(1).max(80).optional(),
      width: z.number().int().min(0).max(20000).optional(), height: z.number().int().min(0).max(20000).optional(),
    }),
    response: z.object({
      captured_at: z.string(), count: z.number(), deleted_ids: z.array(z.number()),
      frame: z.object({
        id: z.number(), title: z.string(), captured_at: z.string(), imageUrl: z.string().nullable(),
        width: z.number(), height: z.number(), favorite: z.boolean(),
      }),
    }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const db = ctx.db<typeof schema>(); const now = new Date();
      const temp = await ensureTempFolder(ctx);
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title ?? "实时帧",
        document: JSON.stringify({ kind: "liveframe", width: args.width ?? 0, height: args.height ?? 0 }),
        folderId: temp.id, tags: "[]", createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("这一帧没存上。");
      await storePhotoImage(ctx, ins.id, args.imageBase64, args.mimeType);
      // Rolling window: the 101st frame pushes the oldest out.
      const { rows, deleted } = await pruneLiveFrames(ctx);
      const row = await drawingById(ctx, ins.id);
      return {
        captured_at: now.toISOString(), count: rows.length, deleted_ids: deleted,
        frame: {
          id: ins.id, title: args.title ?? "实时帧", captured_at: now.toISOString(),
          imageUrl: row?.imageBlobKey ? await blobUrl(ctx, row.imageBlobKey) : null,
          width: args.width ?? 0, height: args.height ?? 0, favorite: false,
        },
      };
    },
  }),
  listLiveFrames: defineAction({
    description: "Sunny 和用户看实时视频最近的帧：临时文件夹里保留的全部帧（每 1.5 秒一帧、最多最近 100 张约 150 秒、默认 7 天），从最旧到最新，每帧有 id、第几帧 number、倒数第几帧 from_newest（1 是最新）、captured_at 时间和预览图。Sunny 要真正看画面内容时，先用它定下哪几帧，再用 getLiveFrameImages 取那几帧的图片看；用户说「倒数第 3 帧」「14:32:05 那帧」都先在这里对上 id。",
    request: z.object({}),
    response: z.object({
      frames: z.array(liveFrameSchema), count: z.number(),
      limit: z.number(), retention_days: z.number(),
    }),
    async handler(ctx) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      return {
        frames: await liveFrameSummaries(ctx, rows), count: rows.length,
        limit: LIVE_FRAME_LIMIT, retention_days: (await ensureTempFolder(ctx)).retentionDays,
      };
    },
  }),
  getLiveFrameImages: defineAction({
    description: "Sunny 取实时视频指定帧的真图片来看和用户讨论：ids 一次最多 10 帧（id 先用 listLiveFrames 对上时间或倒数第几帧），每帧带 imageBase64，解码存本地文件逐帧看；已经被滚动删掉的 id 在 missing_ids 里，如实告诉用户那一帧已经滚出最近 100 张了，不要拿别的帧冒充。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(10) }),
    response: z.object({
      frames: z.array(z.object({
        id: z.number(), title: z.string(), captured_at: z.string(),
        imageBase64: z.string(), mimeType: z.string(),
      })),
      missing_ids: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const frames = []; const missing: number[] = [];
      for (const id of args.ids) {
        const row = await drawingById(ctx, id);
        const [image] = row && liveFrameDoc(row)
          ? await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, id)).limit(1)
          : [];
        if (!row || !image) { missing.push(id); continue; }
        frames.push({
          id, title: row.title, captured_at: row.createdAt.toISOString(),
          imageBase64: image.imageBase64, mimeType: image.mimeType,
        });
      }
      return { frames, missing_ids: missing };
    },
  }),
  getLiveFrame: defineAction({
    description: "Sunny 读实时视频区最新一帧分析（比如用户问看到的是什么植物）：includeImage:true 带 imageBase64，解码存本地文件看图；这是每 1.5 秒截帧、最近 100 张里的最新一帧，不是连续实时流，注意 captured_at 时间。要看更早的帧用 listLiveFrames 加 getLiveFrameImages。",
    request: z.object({ includeImage: z.boolean().default(true) }),
    response: z.object({
      id: z.number().nullable(), imageBase64: z.string().nullable(),
      mimeType: z.string().nullable(), captured_at: z.string().nullable(), count: z.number(),
    }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      const latest = rows[rows.length - 1];
      if (!latest) return { id: null, imageBase64: null, mimeType: null, captured_at: null, count: 0 };
      const [image] = await ctx.db<typeof schema>().select().from(schema.photoImages)
        .where(eq(schema.photoImages.photoId, latest.id)).limit(1);
      return {
        id: latest.id, imageBase64: args.includeImage ? image?.imageBase64 ?? null : null,
        mimeType: image?.mimeType ?? null, captured_at: latest.createdAt.toISOString(), count: rows.length,
      };
    },
  }),
  openLiveFrameInPhoto: defineAction({
    description: "把实时视频最近 100 张里的一帧放到照片区继续编辑交流：用户在画板里点选，或在聊天里跟 Sunny 说哪一帧（Sunny 传 id 最准，也可以传 fromNewest 倒数第几帧、1 是最新，或 number 从最旧数第几帧；都不传就是最新一帧）。复制成一张独立照片打开在照片区（先放临时文件夹、默认 7 天），之后原帧被滚动删掉也不影响这张；帧已经滚出去了会如实报错。",
    request: z.object({
      id: z.number().int().positive().optional(),
      fromNewest: z.number().int().min(1).max(500).optional(),
      number: z.number().int().min(1).max(500).optional(),
    }),
    response: z.object({ photo: photoSummarySchema, frame_id: z.number(), captured_at: z.string(), link: photoLinkResultSchema }),
    async handler(ctx, args) {
      await adoptLegacyLiveFrame(ctx);
      const { rows } = await pruneLiveFrames(ctx);
      const frame = args.id != null
        ? (await drawingById(ctx, args.id)) ?? undefined
        : args.fromNewest != null ? rows[rows.length - args.fromNewest]
        : args.number != null ? rows[args.number - 1]
        : rows[rows.length - 1];
      if (!frame || !liveFrameDoc(frame)) {
        throw new Error(rows.length
          ? `这一帧不在了：现在只保留最近 ${rows.length} 张（最多 100 张），更早的已经被新的顶掉了。`
          : "还没有实时帧，先在实时视频点开始捕捉。");
      }
      const db = ctx.db<typeof schema>();
      const [image] = await db.select().from(schema.photoImages).where(eq(schema.photoImages.photoId, frame.id)).limit(1);
      if (!image) throw new Error("这一帧的图片没留着，换一帧试试。");
      const doc = liveFrameDoc(frame);
      const now = new Date();
      const photoDocNew: PhotoDoc = {
        kind: "photo", width: doc?.width ?? 0, height: doc?.height ?? 0,
        originalName: frame.title, originalFormat: "实时视频帧",
        storedFormat: image.mimeType === "image/png" ? "PNG" : "JPEG",
        editLog: [`从实时视频选的一帧：${frame.title}`], sunnyStatus: "idle",
      };
      const [ins] = await db.insert(schema.drawings).values({
        title: `${frame.title} · 照片`.slice(0, 80), document: JSON.stringify(photoDocNew),
        sourceId: frame.id, folderId: (await ensureTempFolder(ctx)).id, tags: "[]",
        createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("这一帧没放进照片区，请再试一次。");
      await storePhotoImage(ctx, ins.id, image.imageBase64, image.mimeType);
      await patchBoard(ctx, { photoId: ins.id });
      const link = await linkCurrentPhoto(ctx, ins.id);
      ctx.invalidateQueries();
      const row = await drawingById(ctx, ins.id);
      if (!row) throw new Error("这一帧没放进照片区，请再试一次。");
      return { photo: await photoSummary(ctx, row), frame_id: frame.id, captured_at: frame.createdAt.toISOString(), link };
    },
  }),
  saveLiveClip: defineAction({
    description: "把实时视频区录的一小段（或 Sunny 合好的配音视频）存进视频区和素材管理，能播放、醒目下载到本地；同样进素材管理临时文件夹、默认 7 天、收藏不删。",
    request: z.object({
      title: z.string().trim().min(1).max(80), videoBase64: z.string().min(100).max(160_000_000),
      mimeType: z.string().max(80), posterBase64: z.string().max(6_000_000).optional(),
      prompt: z.string().max(500).optional(),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>(); const now = new Date();
      const [ins] = await db.insert(schema.drawings).values({
        title: args.title,
        document: JSON.stringify({ kind: "video", prompt: args.prompt ?? "实时视频捕捉", status: "done", sourceTitle: "实时视频区" }),
        ...(await placeForNewWork(ctx)), createdAt: now, updatedAt: now,
      }).returning({ id: schema.drawings.id });
      if (!ins) throw new Error("视频没存上，请再试一次。");
      const ext = args.mimeType.includes("mp4") ? "mp4" : "webm";
      const key = `videos/${ins.id}.${ext}`;
      await ctx.blobs.put(key, base64ToBytes(args.videoBase64), { contentType: args.mimeType });
      let posterKey: string | null = null;
      if (args.posterBase64) {
        posterKey = `videos/${ins.id}-poster.jpg`;
        await ctx.blobs.put(posterKey, base64ToBytes(args.posterBase64), { contentType: "image/jpeg" });
      }
      await db.update(schema.drawings).set({
        document: JSON.stringify({ kind: "video", prompt: args.prompt ?? "实时视频捕捉", status: "done", sourceTitle: "实时视频区", videoBlobKey: key }),
        ...(posterKey ? { imageBlobKey: posterKey } : {}),
      }).where(eq(schema.drawings.id, ins.id));
      ctx.invalidateQueries();
      return { id: ins.id };
    },
  }),

  deleteDrawing: defineAction({
    description: "删除一份作品（所有区都一样：照片、录音/音频、实时帧、涂画、像素、3D、AI图、视频）：临时文件夹就是垃圾桶，删除不是销毁，整份原样放进素材管理的临时文件夹、标上已删除，从自己那个区消失；默认 7 天（从点删除起算）内能从临时文件夹点开找回、提到其他文件夹或收藏，7 天没提走每日清理才真正自动删除。返回临时文件夹期限天数，界面照实际天数说。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), retention_days: z.number() }),
    async handler(ctx, args) {
      const row = await drawingById(ctx, args.id);
      if (row) await trashRow(ctx, row);
      ctx.invalidateQueries();
      return { ok: Boolean(row), retention_days: (await ensureTempFolder(ctx)).retentionDays };
    },
  }),
} satisfies ActionsModule;
