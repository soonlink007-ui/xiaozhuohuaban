# Xiaozhuo Huaban (小卓画板) · User Guide

Xiaozhuo Huaban is a Chinese-language creation board that runs as a Muse space: talk with Muse while you sketch, make pixel art, build 3D, and generate images, video and audio, with all assets managed in one place. It suits learning game development, making small-game assets, and sketching ideas. The original is the universal version: one project auto-adapts to iPhone, iPad, iPad Pro, Mac and Android phones — no per-device clones. Data lives on the cloud machine of your own Muse account; different accounts do not share drawings. A dynamic space has no public share link; to let someone else use it, send them this repository and rebuild it in their own Muse account.

Current version: v4.8 (2026-12-19). New in v4.6: Muse writes whole pictures back through compact actions (savePixelArtCompact / saveSketchCompact / saveVoxelSceneCompact / saveModelCompact) — one compact description, expanded on the server, instead of cell-by-cell data that is slow and can exceed limits; History in the four canvas zones keeps the original tab highlighted and has a "‹ Back" return.

## Usage scenario: talk while you draw, Muse sees the same picture

This board is designed to be **used together with Muse**, not alone: you speak to Muse by voice while drawing, building, selecting and editing on the board at the same time. Muse reads the board's latest content in real time and sees exactly the same picture as your screen. Say what to change — "grab the duck on the left of the base image into a new layer", "add a bridge to this block world", "remove the background from this recording", "generate music from this description" — and Muse edits it and writes it back; the board updates automatically. No screenshots, no "send to Muse" button. Every stroke, clear, undo and tab switch syncs to the server immediately, so Muse always reads the newest state.

How to prepare this scenario:

1. In the **same Muse account**, open the board first, then start a voice chat with Muse. With both open, Settings picks this device as the controlled device by default.
2. **One device works**: board and voice chat on the same phone, talk while drawing with your finger; Muse's edits appear on the board automatically.
3. **Two devices are nicer**: open the board on a computer (Mac/Windows browser or Muse client) or iPad for a big screen and mouse/keyboard, and keep the phone beside it just for voice commands — or the other way round. Settings lets you pick the controlled device manually; Muse's new versions open automatically there, while other devices still sync content without being dragged to another tab.
4. Note: the board page cannot see which device Muse's microphone is on. If similar devices are hard to tell apart, tap "voice chat is on this device" on the one you are speaking into, or pick the controlled device manually. Muse reads board data and UI state, not screenshots, so naming the zone, layer or file you mean works best.

## One-sentence deployment

Send this whole sentence to your Muse:

> Please open my GitHub repository https://github.com/soonlink007-ui/xiaozhuohuaban and first read this README and all documents in docs/ in full. Then generate the "小卓画板" space in my own Muse account on the Meta cloud machine directly from the ready-made source in the repository (client/, server/, drizzle/) — do not rewrite it from scratch and do not rebuild it from descriptions; then test zone by zone (draw a stroke, undo, reload, undo again). The debugging lessons in the documents must be followed, especially: undo history stored on the server, linkage off means never changing the other side, and mesh vertex colours must not be dropped; whole-picture write-backs must use the compact actions (savePixelArtCompact/saveSketchCompact/saveVoxelSceneCompact/saveModelCompact), never cell-by-cell/point-by-point/block-by-block document data.

You can also rebuild directly from this repository's source (client/, server/, drizzle/) inside a Muse space. The source is in Muse TypeScript space format (React client + server actions + Drizzle migrations) and depends on the Muse space runtime; a plain web server cannot run it as-is.

## Zones: features and how to use them

The tab bar is one swipeable row, in this order: Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio, Live Video, Assets, Settings, Help. Everything is a tab, never a sub-page.

- **Sketch （涂画）**: sketch on graph paper. Brush/line/rectangle/circle/curve/arrow/text/eraser/fill, layers (only the current layer is edited), box/lasso grab then grab-to-layer/move/delete/recolour; Import an image as a base layer to trace, Export PNG/JPG/WebP/GIF/BMP/SVG/PDF/PPTX. The bottom-left Tools button opens the toolbox: tap a name to use it directly, tap the small box beside it to pin it to the common-tools row.
- **Pixel 2D （像素2D）**: pixel art. Expandable grid, layers, symmetry, dithering, auto-outline, same-colour replace, frame animation with onion skin; PNG export stays crisp — good for game sprites.
- **3D**: smooth models. Orbit/zoom, primitives, 3D lines, STL import; export STL/3MF for printing, GLB/OBJ for game engines. Bottom-left shows the real coordinate precision.
- **Pixel 3D （像素3D）**: Minecraft-style block building (up to 6000 blocks), symmetry, copy top layer, select to recolour/delete/move as a group, one-tap smoothing into a smooth model. A linkage switch with 3D (on by default); off means fully independent.
- **AI Image (AI图）**: describe in words, get an image. History thumbnails carry their prompts; tapping one restores it with no confirmation popup. Regenerating the same prompt is an independent entry; whatever gets replaced goes to the temp folder for 7 days. An optional linkage switch (off by default) sends the AI image into the selected sketch layer.
- **Photos （照片区）**: phone camera or upload. Crop asks for confirmation before committing; rotate/flip/mosaic/blur/colour/undo; write "tell Muse how to edit" requests. Its linkage switch (off by default, mutually exclusive with the AI-image one) sends the photo into the selected sketch layer only.
- **Video （视频区）**: describe motion for a drawing/AI image/photo and generate a short video; tap the cover to play, downloadable. Only the newest per source is kept, favourites exempt.
- **Audio （音频区）**: a fixed-height sound list on top — original recordings, every processed version and every generated sound are separate rows; a round radio button selects exactly one, and all functions below act on the selected file. Originals are never overwritten; processed/generated results are saved as new rows and are not auto-selected. Record/upload, audition, trim/denoise, vocal separation, pitch shift, transcribe (result in its own area below the processing module), generate sound effects/music or find free commercial-use material (gear icon for generation schemes, multi-select to compare). Voice packs: select your own or a family member's speech, tick the speaker's consent, create a pack stored permanently under Assets → Audio → Voice; then pick the pack and type text to have it read aloud.
- **Live Video （实时视频）**: one frame every 1.5 seconds, only the latest 100 kept rolling. Muse reads the latest frame to discuss the scene — it is not a continuous live stream. Pick a frame into Photos to keep editing.
- **Assets （素材管理）**: nine default folders (Sketch, Pixel 2D, 3D, Pixel 3D, AI Image, Photos, Video, Audio, Live Video) plus your own folders. The temp folder auto-deletes after 7 days by default (favourites exempt); deletions go to the temp folder as a recycle bin, recoverable for 7 days. "Manage temp folder contents" can move items to their matching folders in one tap. Works are one row each, sortable/filterable; select to copy/move/delete, duplicate names are asked one by one, whole folders can merge, and ZIP download is the real backup.
- **Settings （设置）**: online devices and the controlled-device choice (default: the device with both voice chat and the board open), font size, etc. Several devices on one account sync content; each keeps its own tab and viewpoint.
- **Help （帮助）**: per-zone instructions and version history.

General rules: everything autosaves; undo history is stored on the server and survives reloads; clear-and-reset first parks the old work in the temp folder; favouriting only prevents auto-deletion and is not a backup — download a ZIP for that.

## File guide

- `README.md`: this user guide (English first, Chinese after).
- `docs/交接说明.md`: detailed handover notes — core features, key design decisions, pitfalls, rebuild order. Read this first to continue development.
- `docs/项目描述-精简分阶段版.md`: the 7-stage rebuild description, sent to Muse one stage at a time.
- `docs/项目描述-通用版.md`: full feature description (including iPhone/iPad/iPad Pro/Mac auto-adaptation).
- `docs/项目描述-iPhone版.md` / `项目描述-iPad版.md` / `项目描述-iPadPro版.md`: single-device descriptions.
- `client/src/`: frontend source; `server/src/`: server actions and schema; `drizzle/`: database migrations; `DATA-PLAN.md`: data and version evolution notes; `space.json`, `package.json`: space and dependency config.

This repository contains no user drawings, photos, audio, databases or secrets; binary files such as the icon are not included in the source snapshot.

## Caveats

- Voice-pack creation and storage are sandbox-verified, but real cloud synthesis (reading text aloud) has not been verified end to end: a pack contains a short processed reference clip (synthesis tools recognise the speaker from it), the first synthesis may need to install tools and take a while, and failures are reported honestly — generic pitch shifting is never passed off as the voice. Extracting a voice requires the speaker's consent.
- Audio generation schemes (six for music, five for sound effects) are verified for settings and grouping only; real cloud generation has not been auditioned scheme by scheme yet.
- Several recent features are sandbox-verified but not each confirmed on a real device; after rebuilding, test zone by zone on a real phone (draw a stroke → undo → reload → undo again is the basic check).
- For free commercial-use material, verify the licence on the source page (CC0/CC-BY or explicit commercial use); if it cannot be verified, do not use it.

---

# 小卓画板 · 使用说明

小卓画板是一个在 Muse 空间里运行的中文创作工具：一边和 Muse 说话，一边涂画、做像素、搭 3D、生成图片/视频/音频，素材统一管理。适合学游戏开发、做小游戏素材、随手画想法。原始版即通用版，一个项目自动适配 iPhone、iPad、iPad Pro、Mac 和安卓手机，不用为每种设备克隆。数据存在使用者自己 Muse 账号的云机上；不同账号的画作不互通。动态空间没有公开分享链接，想让别人用，把本仓库发给他们，在他们自己的 Muse 账号里重建。

当前版本：v4.8（2026-12-19）。v4.6 新增：Muse 整幅写回走紧凑入口（savePixelArtCompact / saveSketchCompact / saveVoxelSceneCompact / saveModelCompact），整幅一次传、服务端展开，不再逐像素/逐点/逐方块传（慢且会超限）；四画布区历史记录打开时原标签保持反白，左上角「‹ 返回某区」回原状态。

## 使用场景：边说话边画，Muse 看同一幅画

小卓画板不是一个人闷头画的工具，它的设计场景是**和 Muse 配合使用**：你一边用语音和 Muse 说话，一边在画板上画、搭、选、改；Muse 实时读到画板最新内容，看到的画面和你屏幕上一模一样。你口头说怎么改——「把底图里左边那只鸭子抓成新图层」「这个方块世界加一座桥」「这段录音去背景音」「按这个描述生成音乐」——Muse 就直接改好写回画板，画面自动更新，不用截图、不用点「发给 Muse 看」。每一笔、清空、撤销、切标签都立即同步到服务端，所以 Muse 随时读到的都是最新样子。

怎么准备这个场景：

1. **同一个 Muse 账号**里，先打开小卓画板，再开始和 Muse 的语音聊天。两样同开，画板设置里默认就选这台为「当前操控设备」。
2. **一台设备也行**：手机上开画板、同时语音聊天，边说边用手指画；Muse 改好的新版本自动显示在画板上。
3. **两台更舒服**：电脑（Mac/Windows 浏览器或 Muse 客户端）或 iPad 打开画板看大画面、鼠标键盘操作，手机放旁边只管说话发指令；也可以反过来。设置里能手动选「当前操控设备」，Muse 改好的版本在选中的那台自动打开，其他台内容照样同步、只是不被带去别的标签页。
4. 注意：画板页面看不到 Muse 的麦克风开在哪台；如果几台同类设备分不清，在正在说话的那台点「语音聊天在这台」，或直接手动选操控设备。Muse 读的是画板数据和界面状态，不是屏幕截图，所以讨论时说清在哪个区、改哪一层/哪个文件，效果最好。

## 一句话部署

把下面整句发给你的 Muse：

> 请打开我的 GitHub 仓库 https://github.com/soonlink007-ui/xiaozhuohuaban ，先通读本仓库 README 和 docs 里的全部说明文档，再直接用仓库里现成的源码（client/、server/、drizzle/）在我自己的 Muse 账号、Meta 云机上生成“小卓画板”空间，不要从零重写、不要按描述重建；生成后逐区测试（画一笔→撤销→刷新→再撤销）。文档里写的调试教训必须遵守，尤其撤销记录要存服务端、联动关时不改另一边、mesh 颜色不能丢；整幅画写回必须走紧凑入口（savePixelArtCompact/saveSketchCompact/saveVoxelSceneCompact/saveModelCompact），不许逐像素/逐点/逐方块传 document。

也可以直接用本仓库源码（client/、server/、drizzle/）在 Muse 空间里重建；源码是 Muse TypeScript 空间格式（React 客户端 + server actions + Drizzle 迁移），依赖里有 Muse 空间运行时，普通网页服务器不能直接跑。

## 各区功能与用法

顶部标签栏一行左右滑动，顺序：涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频、素材管理、设置、帮助。全部是标签页，不跳子页。

- **涂画**：方格纸上画草图。画笔/直线/矩形/圆/曲线/箭头/文字/橡皮/填充，图层（只改当前层），框选/套索抓取后抓成图层/移动/删除/换颜色；「导入」图片成底图层描摹，「导出」PNG/JPG/WebP/GIF/BMP/SVG/PDF/PPTX。左下角「工具」是工具箱，点名字直接用，点右边小框把工具选进常用行。
- **像素2D**：像素画。网格可扩，图层、对称、抖动、自动描边、同色替换、帧动画+洋葱皮；导出 PNG 边缘清晰，适合游戏精灵图。
- **3D**：平滑模型。旋转缩放、基本体、3D 线条、导入 STL；导出 STL/3MF 打印、GLB/OBJ 进游戏引擎。左下角显示实际坐标精度。
- **像素3D**：Minecraft 风方块搭建（最多 6000 块），对称、复制顶层、选取换色/删除/整组移动，一键平滑成光滑模型。与 3D 有联动开关（默认开）；关掉两边独立，改一边不改另一边。
- **AI图**：写一句描述生成图片。历史缩略图带提示词，点选恢复，不弹窗；同提示词重生成是独立一条，被顶掉的进临时文件夹 7 天。联动开关（默认关）可把 AI 图送进涂画选中的图层。
- **照片区**：手机拍照或上传。裁剪先确认再提交；旋转/翻转/马赛克/模糊/调色/撤销；「跟 Muse 说怎么改」写要求让 Muse 改。联动开关（默认关，与 AI图联动二选一）把照片送进涂画选中图层，只替换那一层。
- **视频区**：拿画作/AI 图/照片写动作描述生成短视频，点封面播放，可下载。同一来源只留最新一条，收藏的不删。
- **音频区**：最上是固定高度声音列表，原始录音、每次处理后、新生成的音效/音乐各一条，圆形单选框多选一，下面功能都对选中文件操作；原始永不覆盖，处理和生成另存新条且不自动选中。能录音/上传、试听、剪切降噪、人声分离、变调、转文字（结果在处理模块下方独立区域）、生成音效/音乐/找免费可商用素材（小齿轮里选生成方案，可多选对比）。音色包：选中本人或家人说话声、勾「声音本人同意」制作，存素材管理「音频区/音色」永久保存，之后选音色包输文字就能念。
- **实时视频**：每 1.5 秒存一帧，只留最近 100 张滚动删旧；Muse 读最新帧和你讨论画面，不是连续直播。看中哪帧选进照片区。
- **素材管理**：九个默认文件夹（涂画、像素2D、3D、像素3D、AI图、照片区、视频区、音频区、实时视频区）+ 自建文件夹。临时文件夹默认 7 天自动删（收藏豁免），删除先进临时文件夹当回收站 7 天可找回；「管理临时文件夹中的内容」可一键放到相应的目录；作品一行一条可排序筛选，勾选后复制/移动/删除，重名逐个询问，整夹可合并、ZIP 下载备份。
- **设置**：多设备在线列表、选「当前操控设备」（默认语音聊天与画板同开的那台）、字号等。同一账号几台同时开，内容同步，各台标签页和视角分开。
- **帮助**：各区说明和版本更新记录。

通用规矩：画的东西自动保存，不用点保存；撤销记录存服务端，刷新重开还在；清空并恢复默认会先把旧内容放进临时文件夹；收藏只是防自动删除，不是备份，真备份是下载 ZIP。

## 文件指南

- `README.md`：本使用说明。
- `docs/交接说明.md`：详细交接说明——核心功能、关键设计决定、踩过的坑、重建顺序。继续开发先读它。
- `docs/项目描述-精简分阶段版.md`：分阶段项目描述，仅作功能参考；部署只用现成源码，不要按它重建。
- `docs/项目描述-通用版.md`：完整功能描述（含 iPhone/iPad/iPad Pro/Mac 自动适配）。
- `docs/项目描述-iPhone版.md` / `项目描述-iPad版.md` / `项目描述-iPadPro版.md`：只做对应单设备的描述。
- `client/src/`：前端源码；`server/src/`：服务端 actions 与 schema；`drizzle/`：数据库迁移；`DATA-PLAN.md`：数据与版本演进记录；`space.json`、`package.json`：空间与依赖配置。

仓库不含任何用户画作、照片、音频、数据库和密钥；图标等二进制文件未随源码快照上传。

## 注意事项

- 音色包制作与存放已在沙盒验证，但云机真正合成念字尚未端到端验证：包里封着一小段处理过的参考声（合成工具靠参考声认人），第一次合成可能要装工具、等较久，装不上或跑不动会如实报错，不会拿通用变调冒充。提取音色必须有声音本人同意。
- 音频生成方案（音乐六方案、音效五方案）只验证了设置与分组，尚未真发云端生成逐一试听；实际效果以第一次真实生成为准。
- 多项新版本功能经沙盒验证，未逐项在真机确认；重建后请逐区真机试一遍（画一笔→撤销→刷新→再撤销，是最基本的验收）。
- 找免费可商用素材时要核对来源页许可（CC0/CC-BY 或明确可商用），核对不了不要用。

## v4.7–v4.8（2026-12-19）

- v4.7：首次打开/更新后不再白板，先显示标签栏和打开提示，超时给出重新打开按钮；3D、照片、音频、实时视频、素材管理、帮助等大区改为点开才加载。
- v4.8：新版写回不再把已切到其他区的用户拽走，只提示已同步；本机记住最后停留的区；同步轮询失焦继续、切回立即刷新；照片和AI图取图失败自动重试。
