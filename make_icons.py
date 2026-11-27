#!/usr/bin/env python3
"""우리 아기 약·병원 — 아이콘 만들기 (꽉 찬 사각형, 투명 여백 없음)

    python3 make_icons.py

icon-180.png / icon-192.png / icon-512.png / icon-1024.png 를 만든다.
배경이 캔버스 끝까지 꽉 차 있어 홈 화면에 추가해도 흰 테두리가 생기지 않는다.
"""
from PIL import Image, ImageDraw

BASE = 512
SS = 4  # 슈퍼샘플링 배율

TOP = (78, 150, 255)
BOTTOM = (26, 96, 214)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rounded(draw, box, r, fill):
    draw.rounded_rectangle(box, radius=r, fill=fill)


def render(size: int) -> Image.Image:
    s = BASE * SS
    img = Image.new("RGB", (s, s), BOTTOM)
    d = ImageDraw.Draw(img, "RGBA")

    # 배경: 위에서 아래로 이어지는 파란 그라데이션 (모서리까지 꽉 참)
    for y in range(s):
        d.line([(0, y), (s, y)], fill=lerp(TOP, BOTTOM, y / (s - 1)))

    k = s / BASE  # 좌표 배율

    def box(x1, y1, x2, y2):
        return [x1 * k, y1 * k, x2 * k, y2 * k]

    # 은은한 빛망울 (오른쪽 위)
    d.ellipse(box(300, 18, 560, 278), fill=(255, 255, 255, 26))
    d.ellipse(box(-70, 372, 150, 592), fill=(255, 255, 255, 18))

    # 약병 몸통
    rounded(d, box(170, 196, 342, 424), 44 * k, (255, 255, 255, 255))
    # 뚜껑
    rounded(d, box(198, 132, 314, 204), 22 * k, (233, 242, 255, 255))
    rounded(d, box(212, 166, 300, 206), 10 * k, (255, 255, 255, 255))
    # 라벨
    rounded(d, box(192, 262, 320, 384), 22 * k, (255, 122, 158, 255))
    # 라벨 위 흰 십자
    cx, cy, arm, thick = 256, 323, 34, 15
    rounded(d, box(cx - thick, cy - arm, cx + thick, cy + arm), 6 * k, (255, 255, 255, 255))
    rounded(d, box(cx - arm, cy - thick, cx + arm, cy + thick), 6 * k, (255, 255, 255, 255))

    # 오른쪽 아래 알약 (캡슐)
    capsule_w, capsule_h = 120, 62
    cap = Image.new("RGBA", (capsule_w * SS, capsule_h * SS), (0, 0, 0, 0))
    cd = ImageDraw.Draw(cap)
    cd.rounded_rectangle([0, 0, capsule_w * SS - 1, capsule_h * SS - 1],
                         radius=(capsule_h * SS) // 2, fill=(255, 255, 255, 255))
    cd.rounded_rectangle([capsule_w * SS // 2, 0, capsule_w * SS - 1, capsule_h * SS - 1],
                         radius=(capsule_h * SS) // 2, fill=(255, 205, 219, 255))
    cd.rounded_rectangle([capsule_w * SS // 2 - 3 * SS, 0, capsule_w * SS // 2 + 3 * SS, capsule_h * SS - 1],
                         radius=2 * SS, fill=(255, 255, 255, 140))
    cap = cap.rotate(-28, resample=Image.BICUBIC, expand=True)
    px, py = int(318 * SS), int(352 * SS)
    img.paste(cap, (px, py), cap)

    # 알약 둘레를 살짝 밝게 (배경과 분리되도록)
    return img.resize((size, size), Image.LANCZOS)


def main():
    for size in (1024, 512, 192, 180):
        out = render(size)
        out.save(f"icon-{size}.png", optimize=True)
        print(f"icon-{size}.png · {out.size[0]}×{out.size[1]} · {out.mode}")


if __name__ == "__main__":
    main()
