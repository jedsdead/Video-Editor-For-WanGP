# Video Editor for WanGP

A multi-track video editor that runs as a plugin inside [WanGP](https://github.com/deepbeepmeep/Wan2GP), in its own tab. Cut your generations together, grade them, mix the audio and export, without leaving WanGP.

**Version 5.3.3** · by jedsdeadbaby · MIT licence

![The Edit page: media bin, viewer, inspector and a multi-track timeline](docs/screenshots/edit.png)

## Features

**Timeline**
- Any number of video and audio tracks. A video's audio is linked to it and moves with it (toggle **Link**, or Alt-drag an edge to trim one side only).
- **Magnetic mode (M):** V1 is the main storyline. It closes gaps and pushes clips aside, and clips on the tracks above connect to the V1 clip under them and move with it. Turn it off for free placement, where dropped clips overwrite what's underneath.
- **Select (V)**, **Blade (B)** (Shift-click cuts every track), **Trim (T)** and **Range (R)** tools, with Snap, Magnetic and Link, sit in the timeline's own toolbar beside the zoom.
- **Trim tool (T):** drag a cut between two touching clips to **roll** it (one gets longer as the other gets shorter, nothing else moves); drag a clip's edge to **ripple-trim** it (everything after it moves up or along, on every track); drag the middle of a clip to **slip** it (a different part of its footage in the same place and length), or Alt-drag to **slide** it between its neighbours. A label shows the new timing; Alt on an edge leaves the linked clip alone.
- **Q / W** ripple-trim the clip under the playhead so it starts or ends there (the selected clips if they're under it). **Alt+← / →** nudges the selected clips a frame (Shift: 10 frames).
- **Turn a clip off (Shift+E):** it stays on the timeline, dimmed and hatched, but doesn't play or export. **Clip colours** (right-click → Clip colour) tint a clip and its linked sound. **Replace with…** swaps a clip's footage for the media bin's selected item, keeping its place, length, grade, effects and keyframes. **Unlink (Ctrl+L)** detaches a video's sound for good.
- **Timelines:** a project can hold several timelines (alternate cuts) sharing its media and settings. Switch with the menu at the left of the timeline toolbar; ⋯ makes a new empty one, duplicates the current one, renames or deletes. Switching is undoable. In a range, Del removes it and Shift+Del ripples the rest of the timeline up.
- Snapping (S), marquee and Ctrl/Shift multi-select, copy and paste, in/out points, and full undo and redo.
- **Trackpads:** two-finger scrolling moves along the timeline (and up and down its tracks), and pinching zooms around the pointer (Ctrl+scroll with a mouse). Dragging the playhead, a clip, an edge or a range past the left or right edge scrolls the timeline that way, faster the further you go.
- **Compound clips:** right-click selected clips (on one video track, with their linked audio) → **Make compound clip**. They then act as one clip: they move and trim together, and the compound has its own opacity, transform, fades, colour grade and effects, applied on top of the clips' own. Nothing is re-encoded: double-click to open it and edit, trim, switch takes or regenerate the clips inside, then right-click → **Close compound clip**. **Break apart** puts the clips back as they were.
- **Markers (Shift+M):** named, coloured markers on the ruler and in a Markers panel. Drag to move, double-click to rename; ↑/↓ and snapping include them.
- **Shuttle (J/K/L):** play backwards or forwards, pressing again for 2x, 4x and 8x. Audio scrubbing plays a short burst as you drag the playhead or step frames.
- **Freeze frame (Shift+F)** inserts a held frame at the playhead, and **Reverse (Shift+R)** plays clips backwards (with their audio).
- **Shot detection (Shift+D, or right-click a clip):** finds the cuts inside a clip and splits it into shots after you review them. For WanGP generations whose prompt has a shot list (`[/duration=…]` windows with `[Shot N] At mm:ss`), each detected cut is matched to the shot that asked for it, and every piece carries its shot text into the Inspector, ready for regeneration later.
- **Insert gap at playhead** (Edit menu): opens a gap of any length at the playhead across the unlocked tracks, splitting clips that span it and moving everything after it along, markers and in / out points too. **Close the loop** (right-click a clip → Generate → Loop) generates a shot that joins a clip's end back to its start.

**Keyframes**
- Keyframe volume, opacity, scale, position, rotation, crop, speed and the colour grade. Each keyframe eases to the next with Linear, Ease in, Ease out, S-curve, Fast start, Slow start or Hold.
- Clips show a line for one property (volume on audio, opacity on video; right-click a clip > *Show keyframes for* to switch). Select the clip, then Ctrl+click the line to add a keyframe, drag points to move them, drag the line to raise or lower a section, and right-click a point for its ease or to delete it.
- In the Inspector, ◆ adds or removes a keyframe at the playhead and ◀ ▶ jump between them. Once a property has keyframes, changing it adds one automatically.
- Fades have shapes too: right-click a fade handle, or use the Inspector.

**Transform**
- Position, scale, rotation and crop for every video clip, all keyframeable. **Scale X** and **Scale Y** stretch each axis on its own, with one-click **Fit**, **Fill**, **Stretch**, **Fill width** and **Fill height** (scale evenly, keeping the picture's shape, until it fills the frame's width or height), **Full size** (the clip's own pixels, one per project pixel) and **Anamorphic** desqueeze (1.25× to 2×). **Flip horizontal** and **Flip vertical** mirror a clip (after its effects, so crops stay on the sides you see).
- The viewer shows the frame at **Fit** or at 25% to 400% of the project's resolution (scroll when it's bigger), from the menu under the frame. **Full screen** keeps the transport, so you can play and leave without the keyboard.
- When the side panels are dragged wider, the viewer's controls shrink to fit (then wrap onto two rows) instead of disappearing behind them, and the viewer never gets narrower than 300 px.
- **Clock:** click the viewer's clock (or the one above the track headers, or View > Clock) to show times as timecode or as a frame count; the ruler follows. Select a clip and, while the playhead is over it, the clip shows its own clock at the playhead (time into the clip) as you scrub.
- **Source viewer:** click a video or audio file in the media bin to preview it above the bin: scrub, play (Space), step frames (← →), and mark an **in** (I) and **out** (O) point. Dragging the preview (or the file's tile) onto the timeline then adds only the marked part; the tile shows the marked range and its length. Right-click a file to clear its in, out or both points.
- **Lock the aspect ratio** in the project settings to change width and height together. Its presets are standard delivery sizes: 16:9 up to 4K UHD, DCI 4K, 2.40:1 scope (1280 × 534 to 4096 × 1716), 21:9, vertical and square.
- Handles on the viewer: drag to move, corners to scale, the knob to rotate (Shift snaps to 15°), and crop mode (C) for edge handles. Clicking in the viewer selects the clip under the pointer.

**Effects panel**
- **Generators:** drag onto a video track, or double-click to add at the playhead on the top track (a new track is added if that one is busy).
  - **Title** (also Shift+T)
  - **Solid colour** and **Gradient** (two colours at any angle)
  - **Adjustment layer:** its colour grade and effects apply to everything on the tracks below it for as long as it lasts, with opacity and fades to mix it in.
- **Video effects:** Blur, Sharpen, **Denoise** (smooths noise and grain while keeping edges sharp: strength and radius), Vignette, Film grain, Black & white, Chroma key (with spill removal), Flip, Pixelate, Chromatic aberration, Letterbox (2.76, 2.39, 2, 1.85, 16:9, 4:3 or 1:1, any bar colour), **Glow** (amount, threshold, radius and tint: light bleeding from the bright parts), **Posterize**, **Invert** and **Scanlines**.
- **Colour looks:** Teal & orange, Day for night, Matrix, Sepia, Bleach bypass, Noir, Warm, Cool, Faded film and Cross process, in the Effects panel and the Colour page's Looks section. A look is an effect on top of the clip's grade (the wheels and curves stay as they are): click one to give it to the selected clips (a clip with a look gets the new one instead), drag it onto a clip, and set its amount (keyframable) in the Inspector. The export applies exactly the same maths as the viewer.
  - Drag an effect onto a clip, or click it to add it to the selected clips.
  - In the Inspector, effects stack in order after the colour grade: switch each on or off, move it up or down, reset or remove it. Every slider keyframes with ◆.
  - Right-click a clip to copy, paste or remove its effects.

**Pages**
- **Full screen editor:** the button at the top right fills the screen with the editor (WanGP's own Full Screen, as Showrunner has; in a browser on its own, the browser's full screen). Click it again to go back.
- A **scrub bar** under the viewer when the timeline isn't on screen: in the viewer's full screen and on the Colour page. It shows the shots, markers and in / out range; click or drag to move the playhead.
- Pages, as in Resolve: **Edit** (Shift+4), **Generate** (Shift+5, see below), **Colour** (Shift+6), **Audio** (Shift+7) and **Compress** (Shift+8), switched with the buttons in the top bar. They share the project, viewer and playback; each page remembers its own panel layout.
- **Colour page:** a **Shots** strip of every shot on the timeline in order. Click a shot to grade it (it shows in the viewer), Ctrl/Shift+click to pick several. The wheels, sliders, curves, shot match and LUT sit side by side under it, with the scopes beside the viewer. Right-click a shot to **match the selected shots' colour to it**, copy its grade to them, or reset a grade. The Colour panel still works on the Edit page.
- **Audio page:** the timeline with a wide mixer beside it, the audio effects in the Effects panel, the Inspector for clip effects, and an **Analyser**: the master spectrum with peak hold, loudness over the last 30 seconds (momentary and short-term LUFS) and a stereo phase and balance meter.

**Audio effects**
- **Sound:** reverb, echo / delay, pitch shift (same speed), distortion.
- **EQ and filters:** bass / treble EQ, a ten-band **graphic EQ** (31 Hz to 16 kHz), **parametric EQ**, low cut, high cut, **band pass**, **notch** and an **auto filter** (a sweeping low-pass, auto-wah).
- **Dynamics:** **compressor** (threshold, ratio, attack, release, knee, makeup) and **limiter** (input gain, ceiling, release).
- **Modulation:** **chorus**, **flanger**, **phaser**, **tremolo**, **vibrato**, **auto pan** and **ring modulator**.
- Drag one from the Effects panel onto an audio clip, click it to add it to the selected audio clips, or use **Add audio effect** in the Inspector, where they can be switched on and off, reordered, reset and removed. Whole tracks and the master bus also have an EQ and compressor under the mixer's **FX** buttons.
- EQ and filter effects show their **curve over a live spectrum** of the clip (dim: before its effects, bright: after). Drag the points: graphic EQ bands up and down, the parametric EQ anywhere (scroll for its width), the shelves up and down, the cut, band and notch frequencies left and right. Double-click a band to flatten it.
- They play in the viewer and render the same on export (the same filters, impulse responses, pitch shifter and compressor), before the clip's volume and fades. Modulation effects start their sweep at the clip's start on export; in the viewer the sweep runs freely, so its position can differ.

**Blend modes and masks** (Inspector → Blend & mask)
- **Blend modes:** Normal, Multiply, Screen, Overlay, Add, Darken, Lighten, Difference and Soft light mix a clip with the tracks below it (for light leaks, smoke, overlays).
- **Masks:** a rectangle or ellipse on any video clip, with centre, width, height, feather and invert. It's set on the clip's own picture, so it moves and scales with the clip (and mirrors with a flip). Applied before the clip's effects.
- **Picture in picture:** one-click corners (or the centre) at 25%, 33% or 50%, in the Inspector beside Fit.
- **Stabilise** (right-click a video clip): makes a stabilised copy of the clip's file in the background (ffmpeg's two-pass vidstab, or deshake when vidstab isn't there), Light, Medium or Strong, zoomed to hide the moving edges or not, and puts it in the clip, keeping its timing, grade, effects and WanGP lineage. Undo puts the original back. Copies go in `video_editor/stabilised`.
- **Enhance** (right-click a video or picture clip → **Enhance…**): upscale a clip or apply **DLSS 5 Neural Rendering** with any of WanGP's own spatial upscalers (SeedVR2, FlashVSR, Lanczos...) and temporal upsamplers (RIFE...). The window shows a large preview of the frame at the playhead with a **wipe** between the original and the enhanced picture (or either on its own); scrub or step to any frame. Pick the method, its scale and its settings (read from WanGP, so new upscalers show up by themselves), and each change previews again after a moment, or press **Preview**. Preview just the frame, or 1 or 2 seconds around the playhead (DLSS Neural Rendering and temporal upsamplers use the motion between frames; those previews loop). **Render clip** processes the part of the clip in use, plus half a second each side, in WanGP's queue and adds the result to the clip as a **take** (named after the method, such as "DLSS 5 Neural Rendering ×2"), so you can switch back to the original in the clip's Takes menu. An upscaled take keeps the clip's place and size in the frame; a temporal one keeps its length. Previews jump to the front of WanGP's queue and stay out of its gallery. Methods that can't run on your machine (DLSS 5 without an NVIDIA RTX card, say) are greyed out, with WanGP's reason when you hover.

**Captions** (Captions panel, or Edit → Captions)
- Each caption is a title on a **Captions** track at the top of the timeline, so it shows in the viewer, burns into the export and moves and trims like any clip. Type them in the panel; click a time to go to one.
- **Draft from prompts:** makes captions from the dialogue in the WanGP prompts of the clips on the timeline (the `<d>…</d>` lines, at their `At mm:ss` times, window by window), long enough to read and not past the next line.
- **Transcribe speech…:** listens to the audio tracks you pick with WanGP's own Whisper (the model Deepy and the dialogue models use, set in Configuration > Extensions; Medium or Large-v3 can be picked too) and makes captions timed to the words, broken at pauses and sentence ends, two lines at most. The same take on two tracks is only captioned once, and an in / out range can limit it. It waits for any generation that's running (both use the GPU) and caches what it heard, so redoing it is quick.
- **Style…** sets the font, size, colour, background box, outline and height for every caption. **Import SRT** and **Export SRT**. Untick **Show captions** to leave them out of the viewer and the export (an SRT export still works).

**Titles**
- Drag the **Title** generator from the Effects panel (or press Shift+T). Set the text, font, size, bold and italic, colour, alignment, line height, outline, drop shadow and background box in the Inspector, and animate it with the transform keyframes. Moving and scaling titles glide smoothly in the export too: layers are drawn between pixels, as in the viewer, rather than stepping a pixel at a time.

**Speed**
- A constant speed, or a speed curve with keyframes that can go anywhere from 0% (a freeze frame) to 1000%. Presets: *Ramp to stop*, *Ease to slow-mo* and *Speed up*, starting at the playhead. A graph in the Inspector shows the curve.
- Ramps keep the clip's length and change how much of the source it uses. Linked audio follows the same curve.
- In-between frames on export: nearest frame, frame blend, or optical flow using WanGP's built-in RIFE v4.26 model. This also smooths 16 fps WanGP clips in a 24 or 30 fps project.

**Panels**
- The Effects and Transitions panels' groups (generators, video effects, each family of audio effects) fold away: click a heading, Alt+click to fold or unfold them all. What's folded is remembered.

**Transitions**
- **Dissolve:** cross, film, additive, non-additive, dip to colour.
- **Wipe** and **Slide / Push** at any angle, diagonals included.
- **Iris:** circle, oval, diamond, square, cross (+), X, triangle, each reversible.
- **Clock wipe**, **Venetian blinds** and **Barn door**.
- Every edge-based transition has **Feather**, or a hard edge with a coloured **Border**.
- A transition can be centred on its cut, end at it or start at it (Inspector → Position).
- Three audio crossfades: equal power, linear, dip.

**Colour and scopes**
- Two wheel styles per clip:
  - **Lift / Gamma / Gain** (Resolve-style primaries) with master sliders.
  - **Shadows / Midtones / Highlights** (Final Cut style): a Master wheel plus one per tonal range, each with its own colour, brightness and saturation, and adjustable range boundaries.
  Each clip keeps the values of both styles, and only the selected style is applied, so switching loses nothing.
- Exposure, contrast, saturation, temperature and tint.
- **Dehaze** cuts through haze and fog (below zero adds haze); **Clarity** adds midtone local contrast for crisper detail and texture (below zero softens). Both keyframe with the grade and render the same on export.
- **Curves:** custom curves (master, red, green and blue) and **Hue vs Hue**, **Hue vs Sat**, **Hue vs Lum**, **Lum vs Sat** and **Sat vs Sat**. Click to add a point, drag it, double-click or right-click to remove it; the hue curves have quick R / Y / G / C / B / M points. Curves come after the wheels and sliders and before the LUT, and render the same on export.
- **Colour picker (⌖):** pick a colour in the viewer. On the curves it adds a point at the picked colour (its hue, saturation, luminance or channel value, as the curves see it: after the wheels, before the curves) with a point either side, **Range** apart, so only that range moves. Every colour field (titles, solids, borders, dips) has one too.
- **White balance:** **Auto** evens out the frame's average colour at the playhead (ignoring clipped and near-black pixels); **Pick neutral** makes something grey or white in the picture truly neutral. Per-channel gains before the rest of the grade, with On and Reset.
- **Shot match:** from the Colour page, a per-channel correction that brings a shot's colour and contrast to another shot's (measured over three frames of each, as graded). It sits after the grade and LUT, and can be switched off or cleared in the Colour panel.
- **LUTs:** import `.cube` 3D LUTs and apply one per clip with a mix amount.
- **Grade keyframes:** ◆ in the Colour panel keys the whole grade at the playhead, with an ease to the next keyframe.
- Bypass, and copy and paste a grade between clips.
- Waveform, RGB parade, vectorscope and histogram.

**Audio**
- A mixer with fader, pan, mute, solo and stereo meters for each track, plus a master bus.
- **EQ and compressor** on every track and the master (FX button): low shelf, mid peak and high shelf, plus threshold, ratio, attack, release and makeup, with a gain-reduction meter.
- **Track volume automation:** press **A** on an audio track header to show a volume line across the whole track, then Ctrl+click to add points.
- **Loudness meter** on the master (EBU R128 momentary, short-term and integrated LUFS).
- Clip volume keyframes and fade handles.
- **Normalise loudness** (right-click → Audio, or Edit menu): sets each selected clip's volume so its own sound reaches -14, -16 or -23 LUFS (peaks kept under -1 dBFS) or a peak of -1 or -3 dBFS. Volume keyframes keep their shape.
- **Duck under dialogue** (right-click an audio clip → Audio): lowers the selected clips (music, say) while someone speaks on the other audio tracks, with volume keyframes you can adjust: duck amount, fade down before the speech, fade back up after it, and how readily it counts something as speech.

**Generate page** (Shift+5, or the Generate button in the top bar)
- Every generation from a clip (Extend, Prepend, Bridge, Replace, Fill, Loop, a new shot, a range) opens here, on a page of its own: the clips it joins, the pinned frames and the new footage across the top; start / end images, reference pictures and voice samples on the left; the prompt in the middle; settings and **what gets sent** on the right (model, settings, held frames, length and windows, each picture and audio sample with its `<Picture n>` / `<Audio n>` tag, RefMods, size, seed). **Cancel** or **Queue in WanGP** takes you back to the page you came from.
- **✦ Enhance** under the prompt (here, in the generate dialog, in a block's window and in Make a picture) rewrites it with WanGP's own Prompt Enhancer, in the format of the run's model (an H3 prompt for MiniMax H3, an image prompt for image models), using the enhancer set up in WanGP's Configuration (local or remote) and the shot's length. **Think first** lets it reason before writing; **Stop** leaves the prompt as it was; **Undo** puts back what was there. (It uses the enhancer mode chosen in the Media Generator when it suits a text-only request.) It shows the enhancer what the run will use, when the model's enhancer reads pictures: the start / end images, the reference pictures and the RefMods' own pictures (from the mod files), each labelled the way the prompt names it (`<Picture 2>: RefMod Mara_Sheet (contact sheet)`).
- **Insert** buttons above the prompt add the tag of each picture and audio sample being sent, a new `[Shot n]` or a dialogue line, at the cursor.
- **Prompt checks** as you type: a `<Picture n>` or `<Audio n>` the run doesn't send, references that the prompt never names, whether it fits one window or how many sliding windows it runs, and which RefMods are on.
- With nothing open, the page offers what the selected clip can be given (Extend, Prepend, Bridge, Replace, Regenerate the marked range), a new shot at the playhead or the end of V1, and **Make a picture**.
- **Make a picture:** a still from one of WanGP's image models (Flux, Qwen Image, Z-Image…) with the Media Generator's settings or a preset: prompt, reference pictures (for models that edit or compose pictures), size, how many (1 to 4) and seed. It's queued in WanGP; the pictures go to the media bin (and onto the timeline at the playhead if you ask), ready for start / end images and references.
- **Generation presets** (Edit → Generation presets…, or **Save as preset…** beside the settings): a preset is a copy of the Media Generator's settings: model, steps, guidance, LoRAs, size and the rest (not references, voice samples or RefMods, which are chosen per shot). Every generate window, the Generate page and Fresh take choose where the settings come from: the clip's own, the Media Generator's now, or a preset. The choice is remembered, so picking a preset makes every generation use it whatever the Video Generator tab shows, until you pick something else. Presets can be renamed, updated from the Media Generator and deleted, and are shared by all projects (kept in `video_editor/presets`).
- **Generation size** (on the Generate page): the size every generation in the project runs at, with WanGP's sizes and shapes as presets (by pixel budget: 384p, 480p…; then 16:9, 2.39:1 and the rest), width × height by hand, flip, aspect lock, one or two phases and the H3 VAE ×2, and Render final…. It's on the page before you pick an action and beside each generation's settings (where a run can use its settings' own size instead). The Inspector shows the size and links to it.
- **RefMods** (with Refmods Studio installed, for MiniMax H3): the page, the generate dialog and Fresh take show the RefMods the run's settings have (the ones armed in the Media Generator) and let you pick others from your library: **Add a RefMod…** opens it with thumbnails, search and kinds; each mod has a strength and an on / off switch. A choice made here replaces the settings' own for that run (**Put back the settings' RefMods** undoes it). Making mods, packs and the Prompt Builder stay in Refmods Studio; presets never include RefMods.
- **From Refmods Studio:** its Prompt Builder can send a prompt to the editor as a **block** (a planned shot on V1, at the playhead or the end) with its reference pictures, voice samples and RefMods; generating the block uses them all (they show in the block's window, where they can be changed). Studio can also arm RefMods on the editor, used by the next generations until cleared on the Generate page. Studio's panel-wide RefMod options come along with the mods. The pictures and samples sent are copied into `video_editor/received`, so Studio can tidy up its own copies. (Needs a Refmods Studio version with the Send to Video Editor button.)
- **Other models:** new shots work with any WanGP video model (Wan, LTX, Hunyuan…), at that model's own frame steps, and Extend with **WanGP default** with any model that continues a source video. The editor's own joins (masked, Motion + masked, latent pins, join match) and Final render are made for MiniMax H3.

**Regenerate shots**
- **Regenerate a range:** mark part of a clip with the Range tool (R) or in and out points (I / O), right-click the clip → **Generate → Regenerate … joining the rest**. The editor cuts that part out (with its sound) and opens **Replace** on it, so the new footage joins the frames either side (with masked joins, motion context and join match, as below) and becomes a take of that piece.
- Right-click a WanGP clip or shot: **Re-generate shot with new seed**, **with same seed**, or **Regenerate / extend shot**, also in the Inspector.
- **Settings:** the clip's own saved settings, or the Media Generator's current settings (the model and settings in the Video Generator tab when you last switched to the editor).
- **Prompt:** built for the shot from the original prompt. It keeps the subject definitions and other sections and uses only that shot's text, renumbered as Shot 1 and retimed to start at 00:00. You can edit it before queuing.
- **Start / end image:** none, the shot's own first frame, the previous shot's last frame, or the next shot's first frame (when the model supports them).
- **Audio:** keep the shot's audio, so dialogue stays identical and the new picture lip-syncs to it, or generate new audio.
- **Length:** the shot's length (shots shorter than the model's minimum are generated at the minimum and trimmed) or longer. **Extend** continues the shot from its last frames.
- Regenerations join WanGP's main queue, so they show in its queue and progress bar. Progress shows on the clip and in the Inspector.
- **Takes:** each result is added as a take on its clip, with the original kept as take 1. Switch takes from the Inspector's **Takes** chip, its Generation section or the clip menu. A take with new audio switches the linked audio too. Regenerating a clip (Replace, Fresh take, Regenerate the marked range) keeps the reference pictures, voice samples and RefMods it was made with, even when the settings come from the Media Generator or a preset (which never hold references); they show in the window, where they can still be changed.
- The same seed gives a new result, not the original shot, because the prompt and length differ.

**Generate on the timeline (MiniMax H3)**
- Right-click empty space on a video track → **Generate a new shot here**: a shot from scratch with the Media Generator's settings (or a neighbouring clip's), so a sequence can be built on a blank timeline. Its length can run past one window; WanGP's sliding windows handle it. Reroll it for a new take.
- Right-click a clip → **Generate**: **Extend** (continue out of it), **Prepend** (run into it), **Bridge** (join it to the next clip), **Replace** (regenerate it so it joins both neighbours, as a new take) and **Loop** (end where the edit began). Right-click empty space on a video track for **Fill gap with a generation**.
- **Continuing out of a clip** uses **Motion + masked** by default (below), then Masked + keyframes. **WanGP default** hands the clip to WanGP as its Source Video and lets it continue it exactly as its main page would (Continue Video): the overlap, window size and Discard Last Frames come from the settings (the Media Generator's, or the clip's), the prompt's own tags (`/duration`, `/overlap`, ...) apply, and so does any sliding-window or continuation plugin you have on (Latent Carry and its seamless joins, Sliding Window Anchor...). The editor adds nothing of its own: no pins, holds, crossfade or join match. The clip is kept whole up to the cut and the new footage is placed after it. (A run that arrives on a clip can't be a WanGP continuation, so its arriving side still uses the editor's join.) **Pinned frames inside the run** is the other alternative: the frames are regenerated inside the run and trimmed off.
- **Start / end images:** where nothing is pinned on that side, a generation can start from or end on a picture: a new shot takes both, an Extend can end on one, a Prepend can start from one. Pick the picture at the playhead, an image in the media bin, a video's first or last frame, or choose or drop an image file. They become WanGP's `image_start` / `image_end` (the models that take them: H3 FL2VA and Ref2VA), and count as the generation's own pictures in the prompt: the start image is <Picture 1>, the end image next, and RefMod pictures move up after them.
- **Reference images** (in the generate dialog, for models that take them such as H3 Ref2VA): the run uses the references of the settings it starts from: the ones loaded in the Media Generator, or, from a clip's settings, the pictures WanGP embedded in that clip's file. They're shown with thumbnails; remove any, add an image from the media bin, the picture at the playhead or image files (or drop them on the list), and **Put back** returns to the settings' own. Each run keeps a copy of its references in its folder. A reference whose file is gone (WanGP keeps the ones loaded in its page in a temporary folder that's cleared on restart) is marked missing.
- **Audio** (in the generate dialog, for models that take it such as H3 Ref2VA): the voice / audio references or soundtrack loaded in the Media Generator come along (copied into the run's folder). Change them for a run: up to three **references** (`<Audio 1>`…, voices or sounds reused in the new audio) or one **soundtrack** (kept as the run's sound, the picture follows it); add audio or a video's sound from the media bin, or audio files (or drop them on the list), listen with ▶, remove, or put back the settings' own. Keeping a clip's own sound (Keep audio) uses the same input and takes priority.
- **Sound switches** (in the generate dialog): no music, nobody speaks, ambience only, no sound effects. They rewrite the prompt's `<non_diegetic_music>` and `<overall_soundscape>` sections (or add a line) for that run.
- **Running into a clip** (Prepend, Bridge, Fill, Replace) holds the next clip's first 22, 39 or 56 frames at the end of the run and trims them off, so the new footage arrives exactly on them. Pins can carry their audio too.
- **Masked joins** (the default for arriving; with keyframes, the second choice for leaving): the neighbour's frames are held inside the run by a denoise mask, using WanGP's own Denoise Control Video edit, so H3 never re-draws them and the join has a single rendering. With saved latents the held frames are the neighbour's own latents, and the cut hands over a few frames inside the window, where both files decode identically. **Masked + keyframes** also gives H3 the frames as keyframes to steer toward. Masked joins need a model with Denoise Control Video and a video mask (Ref2VA has both), settings that don't already use a reference or control video, phase 2 tiling off, and an attention mode other than Sol (WanGP's Grouped Rows masking). Otherwise the dialog falls back to pinned keyframes and says why.
- **Motion + masked**: both at once. The earlier part of the clip's tail (17, 34 or 51 frames) goes to H3 as motion-context history, and its last 22 frames are held inside the run by the mask, so the motion carries on and the cut falls inside a single rendering. The held frames' sound is held too, with the history's sound before it. Without masking it falls back to plain motion context.
- **Joins keep the clip's end:** extending (or prepending) never trims the clip you continue from to suit the new run: any trimming comes off the start of the new footage. The one exception is the **seamless join**: when the clip ends at its file's very end, its last 4 frames (which H3 draws slightly differently there) are handed to the new footage, as Latent Carry's Discard Last Frames 4 does; **Keep every frame** turns that off. Whether a join is a continuation or a cut is read from the prompt: when its first shot is a camera cut ("[Shot 1] The camera cuts to …"), the clip is kept whole and the new footage starts after it. The dialog says which.
- **Sliding windows and cuts:** the same rule between windows: a window whose [Shot 1] is a camera cut keeps WanGP's overlap (its sound carries on) but doesn't hold the previous window's last frames.
- **Latent grade:** the editor installs a small add-on into WanGP that saves each H3 generation's latents beside the video. Pins taken from those latents skip a decode/encode round trip, for the cleanest joins. Cuts never move: when the frames before a cut happen to sit on H3's 17-frame grid they're taken as latents, otherwise as pictures (pixel grade; they only guide the new run and are trimmed off it). If **H3 Latent Carry** is installed, the latents it saves with each video (the last 56 frames) are used too, so extending a clip from its end gets latent grade even for videos made before the editor's add-on. Clips without saved latents from either use pixel grade.
- **Join match** (on by default): a generated clip often opens at a slightly different exposure or colour balance from the clip it continues. The editor measures each generated join and corrects the new clip with a per-channel gain that is strongest at the join and fades out over about half a second (and the mirror image where a run arrives on a clip). Joins whose frames are held exactly by a mask need nothing and are left alone. Toggle it per clip in the Inspector.
- **Blend the joins** (pinned frames inside the run): the new clip's own rendering of the neighbour's frames is crossfaded with the neighbour, so the switch between the two renderings is gradual. The crossfades are ordinary transitions positioned to end (or start) at the cut, so you can change or delete them.
- **Seam verdicts:** each join is rated seamless, soft bump or hard cut, shown as coloured bars on the timeline and in the Inspector, with ▶ buttons to play across a join.
- **Sliding windows as separate clips:** each sliding window's full render is kept (from generations made with 3.7 or later: with WanGP 20, which adds each window onto the end of the file, earlier versions couldn't place them). **Split into windows** cuts the clip at its windows, and each piece becomes its own clip of its window's render, trimmed to meet its neighbours: it can be moved, or dragged out to the window's full length, like an extended or prepended clip.
- **Sliding windows:** an extend (or a new shot) longer than the model's longest window runs in WanGP's sliding windows, with the join in the first window; runs that arrive on a clip still fit one window. The clip appears on the timeline after the first window and grows as each one finishes; if you stop the run, the finished windows are kept. Tick **Sliding windows** in the generate dialog to see the window options (it ticks itself when the length needs more than one window, or when the prompt sets its own windows with `[/duration=...]`, which override the length). **Join the windows as Motion + masked** (on by default) joins WanGP's own windows the way the editor joins clips: each window takes the previous one's tail as motion-context history and holds its last 18 frames (and their sound) inside the new window with the denoise mask, so every window seam falls inside one rendering (it uses an overlap of at least 35 frames and discards each window's last 4). With **WanGP default** the windows are left exactly as WanGP runs them (your overlap and discard, and any plugin's joins). Tick **One clip per sliding window** to place the result as one clip per window, or right-click any WanGP clip → **Split at sliding windows**. The cuts come from the windows the add-on saved latents for, else from the clip's WanGP settings (window size, overlap and discarded frames).
- **Sliding Window Clips plugin:** with it installed, "One clip per sliding window" (and Split at sliding windows) uses its files: each window becomes a clip of that window's own file, sound included, rather than a piece cut from the finished video. With WanGP default, the dialog warns when the length you ask for would leave a last window of only a few frames (a whole window's generation for a second or so, and a clip that short) and suggests lengths that fill the windows.
- **Takes and lineage:** generating the same slot again (or **Reroll**) adds a take. Generated clips show what they came from. Each take remembers where it cut its neighbours (a seamless join hands a clip's last 4 frames to the new footage), so switching takes puts the neighbouring cuts back where that take joins them.
- **Live preview** of the generation in the Inspector while WanGP works.
- **Blocks:** plan shots before generating them. Right-click empty space on a video track → **Add a block to generate here…**: a prompt and a length, shown as a dashed slate on the timeline and in the viewer (and left out of exports). Right-click a block → Generate, or **Edit → Generate all blocks** to generate every block left to right, each waiting for the one before: a block that starts where a clip ends continues out of it (an Extend, with the usual joins) unless that's switched off, any other is a new shot. The result takes the block's place and length. A block can also have an **end image** (the picture it lands on: its last frame) and, for a new shot, a **start image**, so a whole sequence of keyframes can be laid out and generated in one go; these need a model that takes them (H3 FL2VA or Ref2VA), and Generate all stops and shows the dialog if the run can't use one. A block that lands on an end image keeps its last frames even when the run comes out a little longer than the block. A block can also have its own **reference pictures**, **voice / audio samples** (references or a soundtrack) and, with Refmods Studio, **RefMods**: used when it's generated in place of the settings' own (left empty, the settings decide).
- **Cast** (the **Cast** page, Shift+9, and a Cast panel on the Edit page): the characters of a project, each with a name, a description, reference pictures, a voice sample and (with Refmods Studio) RefMods. The **Cast** row of a block, the Generate page and the generate dialog picks who's in the shot: their pictures, voices and RefMods go first in its References, Voice / audio and RefMods, in the order they're picked (anything added by hand stays after them), and **Add definitions** writes a `subject_definitions:` line per member into the prompt (`<Subject 1> is Mara, … from <Picture 1>. Voice reference: <Audio 1>.`), replacing the ones it has. A block keeps who's in it rather than copies of their files, so a change to a member reaches every shot they're in. The Cast page lists the members and edits the one picked in place (name, description, pictures, voice, RefMods with their options), shows the definition line it writes and the shots it's in (click one to go to it). **Save to library** keeps a member (with copies of their pictures and voice) for other projects; **Library…** adds one to this project. **Import…** adds Prompt Builder's saved subjects (their description, written as Prompt Builder writes it) or a Showrunner production's cast without opening the production. Importing a Showrunner production brings its cast too (names, pictures, voice, and the RefMods Showrunner Refmods Integration gives them), and each clip and block knows who's in it; **Refresh from Showrunner** updates the members and who's in each shot, adds new members, and leaves a member you've changed here as you have it (and says so).
- **RefMod options:** each RefMod on a block, a generation or a cast member has **Options**: send its pictures as separate pictures, one contact sheet, a video or a group; how strongly it's held (influence); the `<Picture N>` / `<Audio N>` it takes; whether its soundtrack is used, and cleaned. They're kept with the mod whichever RefMod plugin runs it: Refmods Studio uses them all, other RefMod plugins the ones they support. Without Studio, the mods are listed from your RefMod plugin's folder (`loras/refmods_plugin/minimax_h3`), so RefMods work with Refmods For Wan GP and its forks too. With Refmods Studio 1.9 or later, a mod picked in the editor comes with the settings saved for it in Studio (shown on its card), and **Add definitions** has Studio write the RefMods' cast: their `subject_definitions`, `retention_analysis` and (when the prompt has none) `summary`, numbered after the shot's own references, with the editor's members that have no RefMods after them. The Cast page's **Import…** adds a mod's own cast as a member, with the mod as its RefMod, and (Studio 1.9.1+) a saved pack as one member: its subject and description, and its switched-on mods with the pack's settings as the member's RefMods (a "mixed" pack isn't one subject, so it isn't listed).
- **Cast from Prompt Builder:** a block sent with Send to Video Editor can bring the prompt's cast with it (a Refmods Studio version that sends it): each subject joins the project's cast with its description, pictures, voice and RefMods (a member of the same name is used, and one that came from Prompt Builder is updated), and the block knows who's in it. Its pictures stay in the order Prompt Builder sent them, so the prompt's `<Picture N>` labels stay right; picking cast for it in the editor re-orders them as the editor does.
- **Settings drift** (Edit → Compare clips with current WanGP settings…): lists the generated clips on the timeline made with a different model, steps, phases, guidance, shift, sampler, sigmas, resolution or LoRAs from what the Media Generator has now (was → now), and selects them.
- **View → Snap cuts to H3's 17-frame grid** keeps splits and trims of WanGP clips on the grid.
- Saved latents are kept up to 20 GB, oldest removed first. WanGP must be restarted once after installing or updating the editor so the add-on loads.

**Final render (upscale)**
- Edit with fast one-phase drafts, then **File → Render final…** (or right-click clips → **Render final**) refines each continuous stretch of the main track as one piece through WanGP's own phase 2: the drafts, latent-upscaled ×2, with the Turbo LoRA, noise level and steps of your clips' phase 2, and optionally the H3 VAE ×2 on decode. RefMods and references carry over; LoRAs are left out unless you keep them. The **refiner** is Turbo (WanGP's *H3 Original 2 Phases*) or **Open-H3 Regenerate 2K** (*H3 Regenerate 2K 2 Phases*: its own LoRA and fixed noise schedule, silent audio conditioning; the drafts' soundtrack is kept); by default it follows the clips' settings.
- WanGP's H3 presets (*Vanilla 1 Phase*, *Original 2 Phases*, *Regenerate 2K 2 Phases*) work for editor generations too. When the project's generation size switches the number of phases, the editor fits **Custom Sigmas** and per-phase LoRA multipliers to it, and drops the phase-2-only Regenerate LoRA from one-phase drafts.
- Each clip gets a **Final** take (its draft and its sound are kept); **View → Show final renders** switches between drafts and finals. A final goes out of date when its draft is trimmed.
- Stretches longer than one window are refined in overlapping windows blended at every step. A clip rendered next to one that already has a final re-renders a little of that final and holds it, so the two flow into each other.
- The project's **Generation** size (Inspector, with nothing selected) sets the draft size for editor generations; it defaults to the first clip's. Presets give 16:9, 4:3, 1:1, 3:2, 21:9 and 2.40:1 in one of WanGP's resolution groups (320p to 1440p, plus H3's native 768p, which keeps the short side at 768: 1344 × 768, 1024 × 768, 768 × 768, 1856 × 768…): WanGP's own size where it lists that shape, fitted to H3's 32-pixel blocks as WanGP does (720p 16:9 is 1280 × 704), otherwise the largest size of exactly that shape within the group (2.40:1 is 768 × 320 at 384p, 1536 × 640 at 720p, 1920 × 800 at 1080p) or the closest within its pixel cap; picking another group keeps the shape, **Flip** swaps width and height for portrait, and **Lock the aspect ratio** changes both sides together.

**Inspector**
- Click a section heading, or an effect's name, to fold it away. Alt+click folds or unfolds every section. Folded sections are remembered.

**WanGP integration**
- Browse WanGP's output folders and import files in place, with nothing copied.
- **Missing files:** files that are moved, renamed or deleted (even while the editor is open) show as missing, with a banner in the Media panel. **Auto-locate** finds them by themselves: it looks for each file's name on the other drives (a drive letter that changed), around where it was (a renamed or moved folder), beside the project's other files, in WanGP's outputs, the editor's and Showrunner's folders, and your Videos, Downloads, Desktop and Pictures folders, and when several files share the name it takes the one whose size or length fits. **Locate…** points one at its new place by hand, keeping every clip, grade and take that uses it; files with the same names in the folder it's in are relinked too. Right-click → **Relink to another file…** swaps a file for another (it warns when the length differs).
- Clips that WanGP generated show their prompt, seed and settings in the Inspector, and after shot detection, each shot's own text.

**Export**
- H.264, H.265, AV1, **WebM** (VP9 with Opus sound, for the web) or ProRes 422 HQ, at any resolution and frame rate. Fast hardware H.264 / H.265 (NVIDIA NVENC, AMD AMF, Intel Quick Sync, VAAPI on Linux, Apple VideoToolbox) is offered when a test encode shows it works on your machine.
- **Animated GIF** (one palette for the whole clip, no sound; 12 and 15 fps and 480p keep it small), **audio only** (WAV, MP3 or AAC) and **still frame** (PNG or JPEG at the playhead).
- **Loudness normalisation** to -14, -16, -23 or -24 LUFS with a -1 dBFS peak limiter. Every export reports its measured loudness.
- The whole timeline, in/out points or a range selection.
- **Export clips on their own:** right-click a clip (or several) → **Export this clip… / Export selected clips…** renders just that clip with its linked sound, effects, grade and transform, over its own length. With several, each can be its own file or they can go together in one.
- Rendered on the GPU from the original files.
- **De-click:** hard audio cuts get a 5 ms taper either side so the waveform never jumps; joins where the audio carries straight on, or a transition covers the cut, are left alone.
- **Self-check:** after every export the file is read back: its length against the timeline, any decoding errors, black stretches longer than a second, and its loudness and true peak, listed in the export dialog.
- **Disk space:** exports, generations and final renders check there's room first and say how much is needed.
- **Hand-off to Resolve or Premiere** (File → Export for other editors): **FCP 7 XML** (tracks, cuts, speed and reverse, opacity, volume, dissolves, audio crossfades, markers, clips turned off) or a **CMX 3600 EDL** of V1. Grades, effects, titles and keyframes stay in this editor; the export lists what didn't carry over. Check speed changes after importing.
- **OpenTimelineIO** (File → Export / Import OpenTimelineIO): an `.otio` of the timeline for Resolve 18.5 or later (File → Import → Timeline) and other editors through OpenTimelineIO's adapters, with speed, reverse, dissolves, markers and clips turned off. **Import** opens an `.otio` (from Resolve or anywhere else) as a new timeline in the open project, its files used where they are, with media timecode taken into account. Each clip also carries all its settings from this editor, so an `.otio` exported here comes back with its grades, effects, keyframes, titles and links intact.
- **Showrunner** (File → Import Showrunner production…): opens a production from DeepBeepMeep's Showrunner as a new timeline. The chosen takes go on the Shots track where Showrunner's own edit plays them, with their trims, speed and sound; crossfades become dissolves and fades to black or white become dips, cut in the middle of Showrunner's overlap so they show the same frames. Every other take of a shot comes in as a clip take to switch to in the Inspector. Shots not shot yet become blocks with their prompt, length and reference pictures, and generate with **the shot's settings** (Showrunner's template under the shot's own model, size and flags), or a preset or the Media Generator's settings if you pick those instead. The song (at half level in Showrunner's mix mode, with the shots' sound off in song mode), extra sound tracks (in/out, fades, gain), picture overlays and the subtitles come in too, and shot notes become markers. **File → Refresh from Showrunner** reads the production again: a new chosen take becomes the clip's take (its place, grade and effects kept), new takes are added to the clip's takes, blocks whose shot has been shot are replaced by the clip, new shots go on the end, and blocks follow the shot's new prompt and settings unless you've edited them. Shots removed from Showrunner's cut, and shots it moved, are listed rather than changed, so your edit here is kept. The production itself is never changed.
- **Collect project** (File): a ZIP of the project, every file it uses (from all its timelines) and its LUTs, to move it to another machine. **File → Open collected project…** unpacks one and relinks it.

**Compress page** (Shift+8)
- Makes small files: the Video Compressor plugin's engine, built into the editor with a queue. Pick a **target file size** (10, 25, 50, 100 or 500 MB in one click, or any size in MB or MiB) and the bitrate is worked out, the result measured, and re-encoded if needed so it lands as close as possible **without going over**. Or use variable bitrate, constant bitrate or constant quality.
- **Encoders:** H.264, H.265, AV1 and VP9 on the CPU, and NVENC, AMF, Quick Sync, VAAPI or VideoToolbox on the GPU; only the ones that work on your computer are listed. Speed preset, resolution (short side, never upscaled), frame rate, sound (AAC 96 to 320 kbps, copied as it is, or none), container, and keeping WanGP's metadata.
- **What to compress:** **+ Timeline** (the whole timeline, or its in to out part), **+ Selected clips** (each clip on its own), **+ Media bin**, **+ Browse files…** (WanGP's outputs or anywhere on the WanGP computer, several at once), **+ Upload…**, or drop files on the page. From the timeline, **File → Compress the timeline…** and a clip's right-click **Compress this clip** send them there too. Timeline parts are rendered first (high quality) and then compressed.
- **Sound and pictures too**, each with its own settings: sound to **MP3, AAC, Opus, FLAC or WAV (16 or 24-bit)** by target size or bitrate (mono, sample rate, tags kept); pictures to **JPEG, WebP, AVIF** (where supported) **or PNG** by target size (the highest quality that fits) or quality, with a long-side size limit and a reduced-colour PNG option, keeping WanGP's settings in the metadata.
- **Preview:** the selected item plays (or shows) in the middle, with **Original** and **Compressed** to switch between them at the same moment. Videos the browser can't play (HEVC, AV1 in MP4) are shown as a short H.264 copy; the files are never changed.
- A target bigger than a file already is would only make it bigger without looking better: the file's own size (or, for sound, its bitrate) is used instead, and the estimate says so.
- Before you start, the settings panel estimates the bitrate, the size and the quality to expect for the selected item, and warns when a target is too small for its length. Each finished file shows its size against the target and can be **downloaded**, **added to the media bin** or **copied to a folder**; **Again** makes another version with the current settings.

**Layout and interface**
- **One panel system.** Every panel (Media, Effects, Transitions, Markers, Captions, Inspector, Colour, Scopes, Mixer, Shots, Analyser) can sit on the left or right side, in either side's **upper or lower half** (split a side in two and drag the line between them), **beside the timeline**, on the **stage** (under the viewer on the Colour and Audio pages), **floating** in a movable, resizable window, or hidden. Every area has the same header: its tabs and a **⋯** menu to float, split, move or hide the panel.
- **The rail** down the left edge holds the left side's panels as icons: click one to show it, click the one showing to fold the side away for a bigger viewer, drag an icon to move the panel. **Panels** at its foot lists every panel and where it is.
- **Drag a panel** by its tab, rail icon, stage grip or floating window's title bar: the place it will go is highlighted (the foot of a side splits it), and letting go puts it there. Anywhere else floats it; Esc cancels.
- **Layouts:** the **Layout** menu in the top bar has each page's built-in layout and the ones you save under a name (**Save this layout as…**, **Update**, rename, delete), and exports or imports them as a file to take to another computer. Sizes are kept as shares of the window, so a layout fits a laptop and a 4K monitor alike. Each page remembers its own layout.
- **Interface size** (**Aa** in the top bar, or Ctrl + = / Ctrl + − / Ctrl + 0): the whole editor from 80% to 130%, panels, timeline and text together. **Density:** Compact or Comfortable. **Help text:** written out in the panels, or **On hover**, behind an **(i)** on each section's heading.
- **Pop out the viewer** (the button beside full screen, or View menu) into its own window for a second monitor: the picture at the project's full resolution with the timecode; Space, J / K / L and the arrows work there, F or a double-click goes full screen.
- **The status bar** shows every background job, WanGP generations, exports, Compress, Enhance, Stabilise, transcription and Collect, with its progress, and the GPU's memory. Click it for the list: stop a job, or find a generation's clip on the timeline.
- **The Inspector** opens with the selected clip's picture, name (click to rename) and place, and its actions as chips: Extend, Prepend, Replace, Bridge, Fresh take, Reroll, Enhance and Takes. Its track, times and source range are under **Details**.

## Screenshots

| | |
|---|---|
| ![Colour page](docs/screenshots/colour.png) | ![Audio page](docs/screenshots/audio.png) |
| **Colour page:** the shots strip, wheels, curves and scopes | **Audio page:** the mixer, analyser and audio effects |
| ![Effects](docs/screenshots/effects.png) | ![Generate dialog](docs/screenshots/generate.png) |
| **Effects:** generators, video effects and colour looks | **Generate on the timeline:** extend, prepend, bridge and fill with H3 |

![Compress page](docs/screenshots/compress.png)
**Compress page:** a queue of videos, sound and pictures (or the timeline and its clips), a preview of the original and the compressed file, and settings for each kind

The clips in these pictures are abstract test patterns made for the screenshots.

## Installation

1. Close WanGP.
2. Put this repository in WanGP's `plugins` folder as `wan2gp-video-editor`:
   ```
   cd Wan2GP/plugins
   git clone https://github.com/jedsdead/Video-Editor-For-WanGP wan2gp-video-editor
   ```
   Or download the ZIP and extract it so the files sit in `Wan2GP/plugins/wan2gp-video-editor/`. `plugin.py` must be directly inside that folder.
3. Start WanGP, open the **Plugins** tab, enable **Video Editor** and restart WanGP.
4. A **Video Editor** tab appears.

There's nothing extra to install, because the plugin uses the FFmpeg, PyTorch and FastAPI that come with WanGP. Optical-flow speed changes use the RIFE model that WanGP downloads the first time you use RIFE temporal upsampling.

**Working with WanGP's pages**
- **Send to the Video Generator** (right-click a video clip, or Edit → Send the frame at the playhead): the clip's first or last frame as the Media Generator's **start image** or **end image**, the frame at the playhead (as it looks in the viewer: every track, graded) as a start, end or **injected frame** (at a frame number you choose, counted from the in point; for models with Inject Frames, such as H3), or the clip itself, trimmed and graded with its sound, as the **source video** WanGP continues. WanGP's form is filled in and its tab opens; only what the current model takes is offered. Frames and clips are saved in `video_editor/sent` in WanGP's outputs.
- **Shift + right-click on WanGP's pages:** any picture or video WanGP shows (its gallery, other plugins' pages) gets **Add to the media bin** and **Add to the timeline**. A plain right-click keeps the browser's own menu (Loop, Show controls, Save video as…), which a page can't add to.
- **For plugin authors:** other plugins can hand files to the editor with `import video_editor_inbox; video_editor_inbox.enqueue(paths, place="bin")` (or `place="timeline"`), a planned shot with `video_editor_inbox.send_block(prompt, seconds=None, name=None, refmods=rows, references=[pictures], audio=[samples])`, and RefMods with `video_editor_inbox.send_refmods(rows)` (rows as in Refmods Studio's `h3_refmod_state`), or with no import at all by appending paths to `state["video_editor_inbox"]` (picked up when the editor's tab opens). Files are used where they are.

## Using it

1. Use **Import files** or **Browse outputs…** in the Media panel to bring in clips.
2. Drag clips from the Media panel onto the timeline (or double-click one to add it to the end). Files dragged in from Explorer or Finder are uploaded and placed where you drop them on the timeline, or added to the Media panel when dropped anywhere else.
3. Edit with the tools. Select a clip or transition to change it in the Inspector.
4. Click **Export**.

The first video you add sets the project's resolution and frame rate. You can change them later in File → Project settings.

Projects save automatically. **Help → Keyboard shortcuts** lists every key.

### Main shortcuts

| Key | Action |
|---|---|
| Space | Play / pause |
| J / K / L | Shuttle back / stop / forward (again for 2x, 4x, 8x) |
| ← → / ↑ ↓ | Previous or next frame / edit point |
| V B T R | Select, Blade, Trim, Range tool |
| Q / W | Ripple-trim the clip under the playhead to start / end there |
| Alt+← → | Nudge selected clips a frame (Shift: 10 frames) |
| S / M | Snapping / Magnetic timeline |
| Ctrl+B | Split at the playhead |
| Del / Shift+Del | Delete / ripple delete |
| I / O | Mark in / out |
| Ctrl+T | Transition at the cut under the playhead |
| Ctrl+Alt+C / V | Copy / paste a grade |
| Shift+M / Shift+F / Shift+R / Shift+T | Marker / freeze frame / reverse / title |
| C | Crop handles on the viewer |
| Ctrl+= / Ctrl+− / Ctrl+0 | Interface size up / down / 100% |
| Ctrl+E | Export |

## Where files go

Everything is stored in `<WanGP output folder>/video_editor/`:

| Folder | Contents |
|---|---|
| `projects/` | Saved projects (JSON) |
| `exports/` | Finished exports |
| `compressed/` | Files made on the Compress page |
| `enhance/` | Enhance previews and the clip parts sent to WanGP (enhanced takes are saved in WanGP's outputs) |
| `media/` | Files you uploaded with *Import files* |
| `luts/` | Imported `.cube` LUTs |
| `cache/` | Preview proxies (including reversed ones), thumbnails and waveforms; safe to delete |

## How it works

The editor is a web page served by WanGP through the plugin web-app API and shown inside the tab. The viewer composites clips with WebGL from lightweight 540p proxies, or from the original files when the viewer's quality menu is set to **Full res**. Export re-renders every frame from the original files with PyTorch, on the GPU when available, using the same colour, transition and speed maths, so the export matches what you saw.

**GPUs:** export, effects and transcription run on NVIDIA and AMD GPUs (through PyTorch's CUDA or ROCm builds) and on Intel GPUs, both with the Intel fork of WanGP ([Wan2GP-XPU](https://github.com/saintorphan/Wan2GP-XPU)) and with a WanGP that uses PyTorch's XPU devices directly; otherwise on the CPU. Hardware encoders (NVENC, AMF, Quick Sync, VAAPI, VideoToolbox) are offered only once a test encode works. On Linux machines with several GPUs, VAAPI and Quick Sync are tried on each render device (`/dev/dri/renderD128`, `renderD129`...) and use the first that works; set `VE_RENDER_DEVICE=/dev/dri/renderD129` before starting WanGP to choose one. Linux users: WanGP uses the system ffmpeg, which usually has VAAPI but not always Quick Sync, and VAAPI encoding on Intel needs the `intel-media-va-driver-non-free` package.

## Roadmap

- Multicam editing, nested sequences, audio noise reduction.

## Licence

MIT. See [LICENSE](LICENSE).

## Attributions

The timeline generation features were inspired by [comfyui-obvpm-timeline](https://github.com/chanon/comfyui-obvpm-timeline) by chanon, a timeline for MiniMax H3 in ComfyUI. Its design and published findings shaped the ideas behind extending, prepending, bridging and filling with pinned frames, masked joins and handing over inside the held window, seam ratings, takes and lineage, crossfading a join across the frames both sides rendered, correcting exposure at joins, and de-clicking hard audio cuts. Thank you for sharing that work.

No code from that project is included here. The Video Editor's implementations were written independently for WanGP: masked joins use WanGP's own Denoise Control Video masking, and Join match is its own method.

The Compress page's engine is ported from the Video Compressor plugin for WanGP (also by jedsdeadbaby, MIT).
