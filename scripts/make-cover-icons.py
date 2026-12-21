#!/usr/bin/env python3
"""v1.19.5（#2）：生成软件内嵌默认封面图标（assets/covers/*.png）。

设计意图
  书籍 / 文本 / 漫画 / 有声书 / 音频 / 网络书 在「没有内嵌封面」或「封面加载失败」时，
  使用软件内置的默认封面：程序化渐变底 + 对应文件类型的白色线性图标。
  这里生成 6 枚 256×256 透明 PNG（4× 超采样后降采样，边缘平滑），
  由 util.js 的 genCoverHTML() 以 <img> 形式嵌进 .gen-cover。

用法：python3 scripts/make-cover-icons.py
"""
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'covers')
os.makedirs(OUT, exist_ok=True)

S = 1024          # 工作画布（4× 超采样）
W = 256           # 输出尺寸
LW = 40           # 线宽
WHITE = (255, 255, 255, 255)


def canvas():
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    return img, ImageDraw.Draw(img)


def save(img, name):
    img.resize((W, W), Image.LANCZOS).save(os.path.join(OUT, name + '.png'))


def rrect(d, box, r, width=None, fill=None):
    d.rounded_rectangle(box, radius=r, outline=WHITE if fill is None else None,
                        fill=fill, width=width or 0)


def line(d, pts, width=LW):
    d.line(pts, fill=WHITE, width=width, joint='curve')
    for p in (pts[0], pts[-1]):
        d.ellipse([p[0] - width // 2, p[1] - width // 2,
                   p[0] + width // 2, p[1] + width // 2], fill=WHITE)


# ---------------- 书籍：精装书 + 书签带 ----------------
def icon_book():
    img, d = canvas()
    # 封面主体
    rrect(d, [250, 200, 774, 824], 46, width=LW)
    # 书脊
    line(d, [(372, 220), (372, 804)])
    # 书签带
    d.rounded_rectangle([560, 200, 664, 430], radius=26, fill=WHITE)
    d.polygon([(560, 430), (664, 430), (612, 372)], fill=(0, 0, 0, 0))
    # 封面上的两条文字线
    line(d, [(460, 500), (660, 500)])
    line(d, [(460, 590), (610, 590)])
    # 书页底边
    line(d, [(250, 740), (774, 740)])
    return img


# ---------------- 文本：折角文档 ----------------
def icon_text():
    img, d = canvas()
    pts = [(270, 190), (590, 190), (760, 360), (760, 834), (270, 834)]
    line(d, pts + [pts[0]])
    # 折角
    line(d, [(590, 190), (590, 360), (760, 360)])
    # 文字行
    for y, x2 in ((470, 650), (560, 650), (650, 580), (740, 650)):
        line(d, [(380, y), (x2, y)])
    return img


# ---------------- 漫画：画格 + 对话气泡 ----------------
def icon_comic():
    img, d = canvas()
    rrect(d, [190, 220, 834, 804], 48, width=LW)
    # 画格分割：左列竖线 + 右下横线
    line(d, [(512, 240), (512, 784)])
    line(d, [(532, 512), (814, 512)])
    # 右上格气泡
    d.ellipse([590, 290, 760, 420], outline=WHITE, width=LW)
    d.polygon([(626, 404), (672, 452), (684, 400)], fill=WHITE)
    # 左下格山形（画面）
    line(d, [(238, 720), (372, 560), (452, 660), (492, 600)])
    return img


# ---------------- 有声书：耳机 + 播放键 ----------------
def icon_audiobook():
    img, d = canvas()
    # 头梁弧
    d.arc([232, 170, 792, 730], 180, 360, fill=WHITE, width=LW)
    # 弧两端圆帽
    for cx in (232 + LW // 2, 792 - LW // 2):
        d.ellipse([cx - LW // 2, 430, cx + LW // 2, 430 + LW], fill=WHITE)
    # 左右耳罩
    d.rounded_rectangle([186, 470, 292, 720], radius=48, fill=WHITE)
    d.rounded_rectangle([732, 470, 838, 720], radius=48, fill=WHITE)
    # 中央播放三角
    d.polygon([(452, 500), (452, 700), (624, 600)], fill=WHITE)
    return img


# ---------------- 音频：波形条 ----------------
def icon_audio():
    img, d = canvas()
    bars = [(250, 600), (378, 440), (506, 330), (634, 470), (762, 610)]
    bw = 84
    for cx, top in bars:
        d.rounded_rectangle([cx, top, cx + bw, 820 - (top - 330) // 2], radius=bw // 2, fill=WHITE)
    return img


# ---------------- 网络书：地球 + 信号 ----------------
def icon_net():
    img, d = canvas()
    d.ellipse([232, 190, 792, 750], outline=WHITE, width=LW)
    # 经线
    d.ellipse([382, 190, 642, 750], outline=WHITE, width=LW)
    # 纬线
    line(d, [(244, 470), (780, 470)])
    d.arc([232, 300, 792, 640], 0, 180, fill=WHITE, width=LW)
    # 右下角下载箭头
    d.ellipse([640, 620, 860, 840], fill=(0, 0, 0, 0))
    line(d, [(750, 636), (750, 806)])
    line(d, [(690, 748), (750, 808), (810, 748)])
    return img


ICONS = {
    'book': icon_book,
    'text': icon_text,
    'comic': icon_comic,
    'audiobook': icon_audiobook,
    'audio': icon_audio,
    'net': icon_net,
}

if __name__ == '__main__':
    for name, fn in ICONS.items():
        img = fn()
        save(img, 'cover-' + name)
        print('wrote assets/covers/cover-%s.png' % name)

    # 预览拼图（浅色底 + 渐变底各一排），便于人工核对图标观感
    keys = list(ICONS.keys())
    cell = 160
    sheet = Image.new('RGBA', (cell * len(keys), cell * 2), (242, 242, 244, 255))
    grads = [(58, 74, 92), (92, 58, 58), (60, 74, 58), (74, 60, 92), (92, 74, 46), (47, 69, 80)]
    for i, k in enumerate(keys):
        ic = Image.open(os.path.join(OUT, 'cover-%s.png' % k)).resize((cell, cell), Image.LANCZOS)
        sheet.alpha_composite(ic, (i * cell, 0))
        g = Image.new('RGBA', (cell, cell), grads[i] + (255,))
        g.alpha_composite(ic)
        sheet.alpha_composite(g, (i * cell, cell))
    sheet.convert('RGB').save(os.path.join(ROOT, '.devtools', 'shots', 'cover-icons-preview.png'))
    print('preview: .devtools/shots/cover-icons-preview.png')
