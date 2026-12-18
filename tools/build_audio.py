#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
古诗背诵工作台 · 朗读音频构建脚本（v2 · 云端神经网络音色）

朗读内容：题目 → 朝代 · 作者 → 诗句。
文本先经 pron.js 校音表处理（多音字换同音字），再交给云端 TTS 合成，
所以听起来与原文一致，同时音色比系统语音自然得多。

用法：
    python3 tools/build_audio.py                    # 全部重新生成（默认晓晓女声）
    python3 tools/build_audio.py --voice yunjian    # 换音色（见 VOICES）
    python3 tools/build_audio.py --check            # 只打印校音与朗读文本，不合成
    python3 tools/build_audio.py --only 1           # 只生成第 1 首（调试）
    python3 tools/build_audio.py --engine say       # 断网时用系统语音兜底

依赖：
    pip3 install edge-tts        （需联网，只在生成本地音频时需要）
    ffmpeg                        （转码；没装则回退 afconvert）
"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "audio"

# 可选音色（微软神经网络语音，中文普通话）
VOICES = {
    "xiaoxiao": ("zh-CN-XiaoxiaoNeural", "晓晓 · 女声，自然亲和（默认，适合孩子跟读）"),
    "yunjian": ("zh-CN-YunjianNeural", "云健 · 男声，浑厚沉稳（适合古诗韵味）"),
    "yunyang": ("zh-CN-YunyangNeural", "云扬 · 男声，播音腔，字正腔圆"),
    "xiaoyi": ("zh-CN-XiaoyiNeural", "晓伊 · 女声，清亮偏年轻"),
    "yunxi": ("zh-CN-YunxiNeural", "云希 · 男声，年轻清朗"),
}
DEFAULT_VOICE = "xiaoxiao"

RATE = "-20%"      # 语速：比正常慢 20%，孩子跟得上
GAP_MS = 650       # 标题与正文之间的停顿
BITRATE = "48k"
SR = 24000


# ---------------------------------------------------------------- 数据读取
def load_data():
    """用 node 读 catalog.js + pron.js，拿到每首诗的 key、朗读分段文本。"""
    js = r"""
    global.window = {};
    require('./catalog.js');
    require('./pron.js');
    const cat = window.DEFAULT_CATALOG;
    const P = window.PRON;
    const norm = s => String(s == null ? '' : s).replace(/[（(][^）)]*[)）]/g, '').replace(/\s+/g, '').trim();
    const pkey = p => norm(p.t) + '@' + norm(p.a) + '@' + (p.q ? norm(p.q) : '');
    const poems = [];
    cat.levels.forEach(lv => lv.poems.forEach(p => {
      const raw = (p.l || []);
      poems.push({
        key: pkey(p), no: p.no,
        t: p.t, d: p.d || '', a: p.a || '',
        saidTitle: P.buildMeta(p.t),
        saidDyn: P.buildMeta(p.d || ''),
        saidAuthor: P.buildMeta(p.a || ''),
        raw: raw, said: raw.map(l => P.build(l))
      });
    }));
    console.log(JSON.stringify({ name: cat.name, poems: poems, metaRules: P.metaRules }));
    """
    out = subprocess.run(["node", "-e", js], cwd=str(ROOT), capture_output=True, text=True)
    if out.returncode != 0:
        sys.stderr.write(out.stderr)
        raise SystemExit("读取 catalog.js / pron.js 失败")
    return json.loads(out.stdout)


def meta_text(p):
    """拼「题目。朝代，作者。」——朝代与作者重复时只念一次（如 汉 / 汉乐府）。"""
    t, d, a = p["saidTitle"], p["saidDyn"], p["saidAuthor"]
    if d and a and (d in a or (d == "南北朝" and a.startswith("北朝"))):
        return f"{t}。{a}。"
    if d and a:
        return f"{t}。{d}，{a}。"
    if d:
        return f"{t}。{d}。"
    if a:
        return f"{t}。{a}。"
    return f"{t}。"


def body_text(p):
    return "".join([s for s in p["said"] if s.strip()])


# ---------------------------------------------------------------- 合成
def ffmpeg_bin():
    return shutil.which("ffmpeg")


def to_m4a(src, dst):
    ff = ffmpeg_bin()
    if os.path.exists(ff):
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(src),
                        "-ac", "1", "-ar", str(SR), "-c:a", "aac", "-b:a", BITRATE, str(dst)],
                       check=True, capture_output=True)
        return
    subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", "48000", str(src), str(dst)],
                   check=True, capture_output=True)


def join_parts(head_mp3, body_mp3, dst):
    """标题段 + 静音 + 正文段，一次编码成 m4a。"""
    ff = ffmpeg_bin()
    gap = GAP_MS / 1000.0
    fc = ("[0:a]aresample=%d,aformat=sample_rates=%d:channel_layouts=mono[a0];"
          "[1:a]aresample=%d,aformat=sample_rates=%d:channel_layouts=mono[a1];"
          "[a0]apad=pad_dur=%.2f[p0];"
          "[p0][a1]concat=n=2:v=0:a=1[o]" % (SR, SR, SR, SR, gap))
    subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(head_mp3), "-i", str(body_mp3),
                    "-filter_complex", fc, "-map", "[o]",
                    "-ac", "1", "-ar", str(SR), "-c:a", "aac", "-b:a", BITRATE, str(dst)],
                   check=True, capture_output=True)


async def edge_one(text, voice, rate, path, retries=3):
    """单段文本 → mp3，失败重试。"""
    import edge_tts
    last = None
    for k in range(retries):
        try:
            await edge_tts.Communicate(text, voice, rate=rate).save(str(path))
            if path.exists() and path.stat().st_size > 1200:
                return True
        except Exception as e:      # 网络抖动 / 服务端限流
            last = e
        await asyncio.sleep(1.2 * (k + 1))
    if last:
        print(f"    edge-tts 失败：{last}")
    return False


def say_wav(text, path, voice="Tingting", rate=135):
    subprocess.run(["say", "-v", voice, "-r", str(rate),
                    "--data-format=LEI16@22050", "-o", str(path), text],
                   check=True, capture_output=True)


def duration(path):
    """ffprobe 不一定装了，退化成解析 ffmpeg -i 的 Duration。"""
    ff = shutil.which("ffprobe")
    if ff:
        try:
            out = subprocess.run([ff, "-v", "error", "-show_entries", "format=duration",
                                  "-of", "default=nw=1:nk=1", str(path)],
                                 check=True, capture_output=True, text=True).stdout.strip()
            return round(float(out), 2)
        except Exception:
            pass
    try:
        err = subprocess.run([ffmpeg_bin(), "-hide_banner", "-i", str(path)],
                             capture_output=True, text=True).stderr
        m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", err)
        if m:
            return round(int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3)), 2)
    except Exception:
        pass
    return 0


# ---------------------------------------------------------------- 主流程
def main():
    args = sys.argv[1:]
    check_only = "--check" in args
    only = int(args[args.index("--only") + 1]) if "--only" in args else None
    engine = args[args.index("--engine") + 1] if "--engine" in args else "edge"
    vkey = args[args.index("--voice") + 1] if "--voice" in args else DEFAULT_VOICE
    if vkey in VOICES:
        voice_id, voice_desc = VOICES[vkey]
    else:
        voice_id, voice_desc = vkey, vkey     # 也允许直接写完整音色名
    rate = args[args.index("--rate") + 1] if "--rate" in args else RATE

    data = load_data()
    poems = data["poems"]

    if check_only:
        print(f"目录：{data['name']}　共 {len(poems)} 首")
        print("=" * 70)
        for p in poems:
            print(f"\n{p['no']:3d} 朗读：{meta_text(p)}")
            changed = [x for x in p["raw"] if x != p["said"][p["raw"].index(x)]]
            if changed:
                for a, b in zip(p["raw"], p["said"]):
                    if a != b:
                        print(f"     原：{a}\n     读：{b}")
        return

    OUT.mkdir(parents=True, exist_ok=True)
    index = {}
    old = OUT / "index.json"
    if old.exists():
        try:
            index = json.loads(old.read_text("utf-8")).get("files", {})
        except Exception:
            index = {}

    todo = [p for p in poems if (not only or p["no"] == only) and body_text(p).strip()]
    for p in poems:
        if not body_text(p).strip():
            print(f"跳过（无正文）：{p['no']} {p['t']}")

    tmpdir = Path(tempfile.mkdtemp(prefix="gushi_audio_"))
    done = fail = 0

    if engine == "edge":
        try:
            import edge_tts  # noqa: F401
        except ImportError:
            raise SystemExit("缺少 edge-tts：先执行  pip3 install edge-tts")

        async def run():
            nonlocal done, fail
            sem = asyncio.Semaphore(3)

            async def one(p):
                nonlocal done, fail
                name = hashlib.md5(p["key"].encode("utf-8")).hexdigest()[:12] + ".m4a"
                dst = OUT / name
                head = tmpdir / (name + ".head.mp3")
                body = tmpdir / (name + ".body.mp3")
                async with sem:
                    ok_h = await edge_one(meta_text(p), voice_id, rate, head)
                    ok_b = await edge_one(body_text(p), voice_id, rate, body)
                if not (ok_h and ok_b):
                    fail += 1
                    print(f"失败：{p['no']} {p['t']}")
                    return
                try:
                    await asyncio.to_thread(join_parts, head, body, dst)
                    index[p["key"]] = {"f": name, "d": duration(dst), "t": p["t"], "a": p["a"]}
                    done += 1
                    print(f"[{done:3d}] {p['no']:3d} {meta_text(p)}  {dst.stat().st_size // 1024}KB")
                except subprocess.CalledProcessError as e:
                    fail += 1
                    print(f"转码失败：{p['no']} {p['t']}  {e}")
                finally:
                    for f in (head, body):
                        if f.exists():
                            f.unlink()

            await asyncio.gather(*[one(p) for p in todo])

        print(f"音色：{voice_desc}（{voice_id}）　语速：{rate}　共 {len(todo)} 首\n")
        asyncio.run(run())
    else:
        for p in todo:
            name = hashlib.md5(p["key"].encode("utf-8")).hexdigest()[:12] + ".m4a"
            dst = OUT / name
            wav = tmpdir / (name + ".wav")
            try:
                say_wav(meta_text(p) + f"[[slnc {GAP_MS}]]" + body_text(p), wav)
                to_m4a(wav, dst)
                index[p["key"]] = {"f": name, "d": duration(dst), "t": p["t"], "a": p["a"]}
                done += 1
                print(f"[{done:3d}] {p['no']:3d} {p['t']}  {dst.stat().st_size // 1024}KB")
            except subprocess.CalledProcessError as e:
                fail += 1
                print(f"失败：{p['no']} {p['t']}  {e}")
            finally:
                if wav.exists():
                    wav.unlink()

    # 清理索引里已失效的诗与孤儿文件
    valid = {p["key"] for p in poems}
    index = {k: v for k, v in index.items() if k in valid and (OUT / v["f"]).exists()}
    keep = {v["f"] for v in index.values()}
    for f in OUT.glob("*.m4a"):
        if f.name not in keep:
            f.unlink()

    meta = {
        "v": 2,
        "engine": engine,
        "voice": voice_id,
        "voiceKey": vkey,
        "voiceDesc": voice_desc,
        "rate": rate,
        "reads": "题目 + 朝代 + 作者 + 诗句",
        "note": "朗读文本经 pron.js 校音表处理（多音字换同音字），发音与原文一致",
        "files": index,
    }
    (OUT / "index.json").write_text(json.dumps(meta, ensure_ascii=False, indent=0), "utf-8")
    # 浏览器不能 fetch 本地 json（file:// 限制），另写一份 JS 版挂到 window
    js_map = {k: "audio/" + v["f"] for k, v in index.items()}
    (OUT / "index.js").write_text(
        "/* 由 tools/build_audio.py 生成，勿手改 */\n"
        "window.AUDIO_META = " + json.dumps({k: meta[k] for k in ("voiceDesc", "reads", "note")},
                                            ensure_ascii=False) + ";\n"
        "window.AUDIO_INDEX = " + json.dumps(js_map, ensure_ascii=False) + ";\n", "utf-8")

    total = sum((OUT / v["f"]).stat().st_size for v in index.values())
    print(f"\n完成：{done} 首成功，{fail} 首失败；共 {total/1024/1024:.1f}MB，索引 {len(index)} 条")
    shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
