import xml.etree.ElementTree as ET
import os, re, json, glob

tree = ET.parse("decompiled/swf_structure.xml")
root = tree.getroot()
tags_el = root.find("tags")

# 1. Index all script files in decompiled/scripts/
# Types:
#   root frame: frame_<F>/DoAction*.as
#   sprite frame: DefineSprite_<SID>[_*]/frame_<F>/DoAction*.as
#   clip action: DefineSprite_<SID>[_*]/frame_<F>/PlaceObject2_<CID>_<DEPTH>/CLIPACTIONRECORD onClipEvent(<EV>).as
#   button action: DefineButton2_<BID>/BUTTONCONDACTION on(<EV>).as

script_registry = [] # list of (script_id, kind, path, source)
script_lookup_frame = {} # (sid_int, frame_int) -> [script_id, ...]
script_lookup_clip = {}  # (sid_int, frame_int, depth_int) -> { event_lower: [script_id, ...] }
script_lookup_btn = {}   # bid_int -> { event_lower: [script_id, ...] }

all_as_files = sorted(glob.glob("decompiled/scripts/**/*.as", recursive=True))
unmatched_as = []

def register_script(kind, path):
    sid = len(script_registry)
    src = open(path, "r", errors="replace").read()
    script_registry.append((sid, kind, path, src))
    return sid

for path in all_as_files:
    rel = path[len("decompiled/scripts/"):]
    parts = rel.split("/")
    if parts[0].startswith("frame_") and len(parts) == 2 and parts[1].startswith("DoAction"):
        fnum = int(parts[0].split("_")[1])
        sc_id = register_script("frame", path)
        script_lookup_frame.setdefault((0, fnum), []).append(sc_id)
    elif parts[0].startswith("DefineSprite_"):
        sp_id = int(parts[0].split("_")[1])
        fnum = int(parts[1].split("_")[1])
        if len(parts) == 3 and parts[2].startswith("DoAction"):
            sc_id = register_script("frame", path)
            script_lookup_frame.setdefault((sp_id, fnum), []).append(sc_id)
        elif len(parts) == 4 and parts[2].startswith("PlaceObject2_"):
            p_parts = parts[2].split("_")
            depth = int(p_parts[-1])
            m = re.search(r"onClipEvent\(([^)]+)\)", parts[3])
            if m:
                ev = m.group(1).strip().lower()
                sc_id = register_script("clip", path)
                script_lookup_clip.setdefault((sp_id, fnum, depth), {}).setdefault(ev, []).append(sc_id)
            else:
                unmatched_as.append(path)
        else:
            unmatched_as.append(path)
    elif parts[0].startswith("DefineButton2_") and len(parts) == 2:
        bid = int(parts[0].split("_")[1])
        m = re.search(r"on\(([^)]+)\)", parts[1])
        if m:
            evs = [e.strip().lower() for e in m.group(1).split(",")]
            sc_id = register_script("button", path)
            for ev in evs:
                script_lookup_btn.setdefault(bid, {}).setdefault(ev, []).append(sc_id)
        else:
            unmatched_as.append(path)
    else:
        unmatched_as.append(path)

print(f"Registered {len(script_registry)}/{len(all_as_files)} scripts. Unmatched: {unmatched_as}")

# 2. Parse SVGs (shapes + morphshapes + static texts)
edit_text_ids = set()
for el in tags_el:
    if el.attrib.get("type") == "DefineEditTextTag":
        edit_text_ids.add(int(el.attrib["characterID"]))

shapes_meta = {}   # str(cid) -> [w, h, drawX, drawY]
shapes_bundle = {} # str(cid) -> svg_str

def normalize_stroke_widths(raw):
    def fix_tag(match):
        tag = match.group(0)
        original = re.search(r'ffdec:original-stroke-width="([0-9.]+)"', tag)
        if original:
            tag = re.sub(
                r'(?<=\s)stroke-width="[0-9.]+"',
                f'stroke-width="{original.group(1)}"',
                tag,
            )
        return tag

    return re.sub(r"<path\b[^>]*>", fix_tag, raw)

def process_svg(cid, svg_path, is_morph=False):
    raw = open(svg_path, "r", encoding="utf-8").read()
    raw = normalize_stroke_widths(raw)
    if is_morph:
        # Remove SMIL <animate .../> tags so static start state renders cleanly
        raw = re.sub(r"<animate\b[^>]*/?>", "", raw)
        raw = re.sub(r"</animate>", "", raw)
    mw = re.search(r'\bwidth="([0-9.]+)px"', raw)
    mh = re.search(r'\bheight="([0-9.]+)px"', raw)
    if not mw or not mh:
        return
    w = float(mw.group(1))
    h = float(mh.group(1))
    if w <= 0 or h <= 0:
        return
    mg = re.search(r'<g transform="matrix\(1\.0,\s*0\.0,\s*0\.0,\s*1\.0,\s*([+-]?[0-9.]+),\s*([+-]?[0-9.]+)\)"', raw)
    tx = float(mg.group(1)) if mg else 0.0
    ty = float(mg.group(2)) if mg else 0.0
    draw_x = round(-tx, 3)
    draw_y = round(-ty, 3)

    # Upgrade to crisp 2x HiDPI vector rasterization for small/medium shapes (< 600px)
    scale_mult = 2.0 if max(w, h) <= 600 else 1.0
    rw = round(w * scale_mult, 2)
    rh = round(h * scale_mult, 2)
    # Inject viewBox on root <svg ...> and update width/height
    def repl_svg_open(m):
        tag = m.group(0)
        if "viewBox=" not in tag:
            tag = tag[:-1] + f' viewBox="0 0 {w} {h}">'
        tag = re.sub(r'\bwidth="[0-9.]+px"', f'width="{rw}px"', tag)
        tag = re.sub(r'\bheight="[0-9.]+px"', f'height="{rh}px"', tag)
        return tag
    raw = re.sub(r"<svg\b[^>]*>", repl_svg_open, raw, count=1)

    shapes_meta[str(cid)] = [round(w, 3), round(h, 3), draw_x, draw_y]
    shapes_bundle[str(cid)] = raw

for p in glob.glob("decompiled/shapes/*.svg"):
    cid = int(os.path.splitext(os.path.basename(p))[0])
    process_svg(cid, p, False)

for p in glob.glob("decompiled/morphshapes/*.svg"):
    cid = int(os.path.splitext(os.path.basename(p))[0])
    process_svg(cid, p, True)

for p in glob.glob("decompiled/texts_svg/*.svg"):
    cid = int(os.path.splitext(os.path.basename(p))[0])
    if cid not in edit_text_ids:
        process_svg(cid, p, False)

print(f"Processed {len(shapes_meta)} vector SVGs (shapes + morphs + static texts)")

# 3. Helpers for matrix & cxform
def parse_matrix(m_el):
    if m_el is None:
        return None
    has_scale = m_el.attrib.get("hasScale") == "true"
    has_rot = m_el.attrib.get("hasRotate") == "true"
    a = round(float(m_el.attrib.get("scaleX", "1.0")), 6) if has_scale else 1.0
    d = round(float(m_el.attrib.get("scaleY", "1.0")), 6) if has_scale else 1.0
    b = round(float(m_el.attrib.get("rotateSkew0", "0.0")), 6) if has_rot else 0.0
    c = round(float(m_el.attrib.get("rotateSkew1", "0.0")), 6) if has_rot else 0.0
    tx = round(int(m_el.attrib.get("translateX", "0")) / 20.0, 3)
    ty = round(int(m_el.attrib.get("translateY", "0")) / 20.0, 3)
    return [a, b, c, d, tx, ty]

def parse_cxform(cx_el):
    if cx_el is None:
        return None
    has_mult = cx_el.attrib.get("hasMultTerms") == "true"
    has_add = cx_el.attrib.get("hasAddTerms") == "true"
    rm = int(cx_el.attrib.get("redMultTerm", "256")) if has_mult else 256
    gm = int(cx_el.attrib.get("greenMultTerm", "256")) if has_mult else 256
    bm = int(cx_el.attrib.get("blueMultTerm", "256")) if has_mult else 256
    am = int(cx_el.attrib.get("alphaMultTerm", "256")) if has_mult else 256
    ra = int(cx_el.attrib.get("redAddTerm", "0")) if has_add else 0
    ga = int(cx_el.attrib.get("greenAddTerm", "0")) if has_add else 0
    ba = int(cx_el.attrib.get("blueAddTerm", "0")) if has_add else 0
    aa = int(cx_el.attrib.get("alphaAddTerm", "0")) if has_add else 0
    if (rm, gm, bm, am, ra, ga, ba, aa) == (256, 256, 256, 256, 0, 0, 0, 0):
        return None
    return [rm, gm, bm, am, ra, ga, ba, aa]

def parse_timeline(sid_int, tag_iter):
    labels = {}
    frames = []
    cur_ops = []
    cur_sounds = []
    fnum = 1
    for sub in tag_iter:
        st = sub.attrib.get("type", "")
        if st == "FrameLabelTag":
            lbl = sub.attrib.get("name", "").lower()
            if lbl and lbl not in labels:
                labels[lbl] = fnum
        elif st == "PlaceObject2Tag":
            depth = int(sub.attrib["depth"])
            move = 1 if sub.attrib.get("placeFlagMove") == "true" else 0
            cid = int(sub.attrib["characterId"]) if sub.attrib.get("placeFlagHasCharacter") == "true" else 0
            name = sub.attrib.get("name", "") if sub.attrib.get("placeFlagHasName") == "true" else ""
            mat = parse_matrix(sub.find("matrix")) if sub.attrib.get("placeFlagHasMatrix") == "true" else None
            cx = parse_cxform(sub.find("colorTransform")) if sub.attrib.get("placeFlagHasColorTransform") == "true" else None
            clip_d = int(sub.attrib["clipDepth"]) if sub.attrib.get("placeFlagHasClipDepth") == "true" else 0
            clip_acts = script_lookup_clip.get((sid_int, fnum, depth))
            cur_ops.append(["p", depth, move, cid, name, mat, cx, clip_d, clip_acts])
        elif st in ("RemoveObject2Tag", "RemoveObjectTag"):
            depth = int(sub.attrib["depth"])
            cur_ops.append(["r", depth])
        elif st == "StartSoundTag":
            snd_id = int(sub.attrib["soundId"])
            sinfo = sub.find("soundInfo")
            stop_flag = 1 if (sinfo is not None and sinfo.attrib.get("syncStop") == "true") else 0
            loops = int(sinfo.attrib.get("loopCount", "0")) if (sinfo is not None and sinfo.attrib.get("hasLoops") == "true") else 0
            cur_sounds.append([snd_id, stop_flag, loops])
        elif st == "ShowFrameTag":
            acts = script_lookup_frame.get((sid_int, fnum), [])
            frames.append({
                "ops": cur_ops,
                "s": cur_sounds,
                "a": acts,
            })
            cur_ops = []
            cur_sounds = []
            fnum += 1
    return {"totalFrames": len(frames), "labels": labels, "frames": frames}

# 4. Parse exports, sounds, editTexts, buttons, sprites, and root timeline
exports = {}
edit_texts = {}
buttons = {}
sprites = {}

for el in tags_el:
    t = el.attrib.get("type", "")
    if t == "ExportAssetsTag":
        ids = [int(x.text) for x in el.find("tags")]
        names = [x.text for x in el.find("names")]
        for cid, nm in zip(ids, names):
            exports[nm.lower()] = cid
    elif t == "DefineEditTextTag":
        cid = int(el.attrib["characterID"])
        b_el = el.find("bounds")
        xmin = round(int(b_el.attrib["Xmin"]) / 20.0, 2) if b_el is not None else 0
        xmax = round(int(b_el.attrib["Xmax"]) / 20.0, 2) if b_el is not None else 100
        ymin = round(int(b_el.attrib["Ymin"]) / 20.0, 2) if b_el is not None else 0
        ymax = round(int(b_el.attrib["Ymax"]) / 20.0, 2) if b_el is not None else 30
        tc_el = el.find("textColor")
        color = "#ffffff"
        if tc_el is not None:
            r = int(tc_el.attrib.get("red", "255"))
            g = int(tc_el.attrib.get("green", "255"))
            b = int(tc_el.attrib.get("blue", "255"))
            color = f"rgb({r},{g},{b})"
        edit_texts[str(cid)] = {
            "varName": el.attrib.get("variableName", ""),
            "fontHeight": round(int(el.attrib.get("fontHeight", "320")) / 20.0, 1),
            "align": int(el.attrib.get("align", "0")),
            "color": color,
            "bounds": [xmin, ymin, xmax, ymax],
        }
    elif t == "DefineButton2Tag":
        bid = int(el.attrib["buttonId"])
        states = {"up": [], "over": [], "down": [], "hit": []}
        chars_el = el.find("characters")
        if chars_el is not None:
            for rec in chars_el:
                rcid = int(rec.attrib["characterId"])
                rdepth = int(rec.attrib["placeDepth"])
                rmat = parse_matrix(rec.find("placeMatrix")) or [1, 0, 0, 1, 0, 0]
                rcx = parse_cxform(rec.find("colorTransform"))
                entry = [rdepth, rcid, rmat, rcx]
                if rec.attrib.get("buttonStateUp") == "true": states["up"].append(entry)
                if rec.attrib.get("buttonStateOver") == "true": states["over"].append(entry)
                if rec.attrib.get("buttonStateDown") == "true": states["down"].append(entry)
                if rec.attrib.get("buttonStateHitTest") == "true": states["hit"].append(entry)
        for k in states:
            states[k].sort(key=lambda x: x[0])
        buttons[str(bid)] = {
            "states": states,
            "actions": script_lookup_btn.get(bid, {}),
        }
    elif t == "DefineSpriteTag":
        sid = int(el.attrib["spriteId"])
        sprites[str(sid)] = parse_timeline(sid, el.find("subTags"))

root_tl = parse_timeline(0, tags_el)

sounds_map = {}
for f in os.listdir("dadnmets/public/assets/swf_sounds"):
    sid = os.path.splitext(f)[0]
    sounds_map[sid] = f"./assets/swf_sounds/{f}"


# Post-pass: upgrade SVG raster dimensions using true max world scale across all timelines/tweens!
import math
def _mat_scale(m):
    if not m: return 1.0
    return max(math.hypot(m[0], m[1]), math.hypot(m[2], m[3]))

def _collect_edges(tl):
    edges = {}
    depth_cid = {}
    for f in tl["frames"]:
        for op in f["ops"]:
            if op[0] == "r":
                depth_cid.pop(op[1], None)
            else:
                d, move, cid, nm, mat = op[1], op[2], op[3], op[4], op[5]
                if cid > 0:
                    depth_cid[d] = cid
                actual_cid = depth_cid.get(d, 0)
                if actual_cid > 0:
                    edges[actual_cid] = max(edges.get(actual_cid, 1.0), _mat_scale(mat))
    return edges

_adj = {0: _collect_edges(root_tl)}
for _sid_s, _tl in sprites.items():
    _adj[int(_sid_s)] = _collect_edges(_tl)
for _bid_s, _bd in buttons.items():
    _be = {}
    for _sl in _bd["states"].values():
        for _d, _cid, _mat, _cx in _sl:
            _be[_cid] = max(_be.get(_cid, 1.0), _mat_scale(_mat))
    _adj[int(_bid_s)] = _be

_max_sc = {int(k): 1.0 for k in shapes_meta}
def _dfs(nid, sc, vis):
    if nid in _max_sc:
        if sc > _max_sc[nid]: _max_sc[nid] = sc
        return
    for cid, esc in _adj.get(nid, {}).items():
        if cid not in vis:
            _dfs(cid, sc * esc, vis | {cid})

_dfs(0, 1.0, {0})
for _ecid in exports.values():
    if str(_ecid) in sprites:
        _dfs(_ecid, 1.0, {_ecid})

_total_px = 0
for _cid_s, _svg in list(shapes_bundle.items()):
    _cid = int(_cid_s)
    _w, _h, _dx, _dy = shapes_meta[_cid_s]
    _mp = re.search(r'<pattern\b[^>]*\bheight="([0-9.]+)"[^>]*\bwidth="([0-9.]+)"', _svg)
    _wsc = _max_sc.get(_cid, 1.0)
    if _mp and "<path" in _svg and _svg.count("<path") == 1:
        # Pure bitmap wrapper shape: native bitmap resolution * 1.25 is already 100% lossless!
        _ph, _pw = float(_mp.group(1)), float(_mp.group(2))
        _bmp_mult = max(_pw / max(0.1, _w), _ph / max(0.1, _h)) * 1.25
        _mult = min(_wsc * 1.6, max(_bmp_mult, _wsc))
    else:
        # Vector shape: 1.6x Retina oversampling on top of true max world display scale!
        _mult = _wsc * 1.6

    _max_side = max(_w * _mult, _h * _mult)
    if _max_side > 1440.0:
        _mult *= 1440.0 / _max_side

    _rw = max(2.0, round(_w * _mult, 2))
    _rh = max(2.0, round(_h * _mult, 2))
    _total_px += _rw * _rh

    def _repl(m):
        t = m.group(0)
        t = re.sub(r'\bwidth="[0-9.]+px"', f'width="{_rw}px"', t)
        t = re.sub(r'\bheight="[0-9.]+px"', f'height="{_rh}px"', t)
        return t
    shapes_bundle[_cid_s] = re.sub(r"<svg\b[^>]*>", _repl, _svg, count=1)

print(f"Smart HiDPI SVG memory footprint: {_total_px * 4 / 1024 / 1024:.1f} MB")

os.makedirs("dadnmets/public/assets", exist_ok=True)
scene_data = {
    "stageWidth": 640,
    "stageHeight": 480,
    "fps": 30,
    "bgColor": "#cccccc",
    "exports": exports,
    "sounds": sounds_map,
    "shapes": shapes_meta,
    "editTexts": edit_texts,
    "buttons": buttons,
    "sprites": sprites,
    "root": root_tl,
}

with open("dadnmets/public/assets/swfScene.json", "w", encoding="utf-8") as f:
    json.dump(scene_data, f, separators=(",", ":"))

with open("dadnmets/public/assets/shapesBundle.json", "w", encoding="utf-8") as f:
    json.dump(shapes_bundle, f, separators=(",", ":"))

with open("/tmp/script_registry.json", "w", encoding="utf-8") as f:
    json.dump(script_registry, f)

print(f"Wrote swfScene.json ({os.path.getsize('dadnmets/public/assets/swfScene.json')/1024:.1f} KB) and shapesBundle.json ({os.path.getsize('dadnmets/public/assets/shapesBundle.json')/1024/1024:.2f} MB)")
print(f"Sprites: {len(sprites)}, Buttons: {len(buttons)}, EditTexts: {len(edit_texts)}, Exports: {len(exports)}, Sounds: {len(sounds_map)}")
