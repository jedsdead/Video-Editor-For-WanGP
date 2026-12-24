"""Hand a frame or a clip to WanGP's Media Generator: as its start image, end image, an injected frame or its source video.

apply() changes the Media Generator's settings (the dict WanGP keeps for the current model in the browser's state), the
way loading settings from a file does; the plugin then refreshes the form and opens the tab. Only the inputs the current
model takes are offered: the flags follow its model definition (image_prompt_types_allowed, and the reference-image or
control-video choice that injects frames)."""

TARGETS = ("start", "end", "inject", "source")


def _strip(flags, letters):
    return "".join(ch for ch in (flags or "") if ch not in letters)


def inject_choice(model_def):
    """(choices dict, value) of the model's option that injects frames at positions (its value has F), or (None, None)."""
    for key in ("image_ref_choices", "guide_custom_choices"):
        choices = (model_def or {}).get(key)
        if not isinstance(choices, dict):
            continue
        for _label, value in choices.get("choices") or []:
            if "F" in (value or ""):
                return choices, value
    return None, None


def capabilities(model_def):
    """What the model takes, for the editor's menu: {target: bool}."""
    allowed = (model_def or {}).get("image_prompt_types_allowed", "") or ""
    image_mode = int((model_def or {}).get("image_outputs", False) or 0)
    return {"start": "S" in allowed and not image_mode, "end": "E" in allowed and not image_mode,
            "source": "V" in allowed and not image_mode, "inject": inject_choice(model_def)[1] is not None and not image_mode}


def parse_positions(text):
    return [p for p in str(text or "").replace(",", " ").split() if p]


def apply(settings, model_def, target, path, position=None, model_name="This model"):
    """Put path into settings as target. Returns a short note on what was set. ValueError when the model can't take it."""
    if target not in TARGETS:
        raise ValueError(f"Unknown target {target!r}")
    can = capabilities(model_def)
    ipt = settings.get("image_prompt_type") or ""
    if target == "start":
        if not can["start"]:
            raise ValueError(f"{model_name} doesn't take a start image")
        settings["image_prompt_type"] = "S" + _strip(ipt, "SVLT")
        settings["image_start"] = [path]
        return "start image"
    if target == "end":
        if not can["end"]:
            raise ValueError(f"{model_name} doesn't take an end image")
        if "E" not in ipt:
            ipt = ipt + "E"
        settings["image_prompt_type"] = _strip(ipt, "T")
        settings["image_end"] = [path]
        always = bool((model_def or {}).get("end_frames_always_enabled"))
        if not always and not any(ch in ipt for ch in "SVL"):
            return "end image (it also needs a start image or a source video)"
        return "end image"
    if target == "source":
        if not can["source"]:
            raise ValueError(f"{model_name} doesn't continue a source video")
        settings["image_prompt_type"] = "V" + _strip(ipt, "SVLT")
        settings["video_source"] = path
        settings["keep_frames_video_source"] = ""
        return "source video (WanGP continues from its end)"
    # injected frame at a frame position of the new video
    choices, value = inject_choice(model_def)
    if value is None:
        raise ValueError(f"{model_name} doesn't take injected frames")
    vpt = settings.get("video_prompt_type") or ""
    had = "F" in vpt
    settings["video_prompt_type"] = _strip(vpt, choices.get("letters_filter") or value) + value
    refs = list(settings.get("image_refs") or [])
    positions = parse_positions(settings.get("frames_positions")) if had else []
    positions = positions[:len(refs)]
    # the first len(positions) images are the injected frames; any after them stay reference images
    refs.insert(len(positions), path)
    pos = str(position).strip() if position not in (None, "") else "1"
    positions.append(pos)
    settings["image_refs"] = refs
    settings["frames_positions"] = " ".join(positions)
    return f"injected frame at position {pos}"
