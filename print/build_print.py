#!/usr/bin/env python3
"""Хэвлэлийн газарт өгөх файлуудыг бэлтгэх скрипт.

Ажиллуулах:  python3 print/build_print.py   (репогийн үндсэн хавтаснаас)
Шаардлага:   Pillow, reportlab, pypdf, ghostscript (gs), pdftoppm (poppler-utils)

Гаралт (print/output/):
  - Зураг бүрийг 300 ppi, 3 мм bleed, тайрах тэмдэгтэй, CMYK PDF болгоно.
  - docs/*.pdf баримтуудыг 3 мм bleed, тайрах тэмдэгтэй, фонтыг муруй (outline)
    болгосон CMYK PDF болгоно.
  - PREFLIGHT.csv — файл бүрийн хэмжээ, нягтшил, анхааруулга.
"""
import csv
import glob
import io
import os
import shutil
import subprocess
import tempfile

from PIL import Image, ImageFilter, ImageOps
from pypdf import PdfReader, PdfWriter, Transformation
from pypdf.generic import RectangleObject
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "print", "output")
MM = 72 / 25.4            # 1 мм = pt
BLEED = 3                 # мм
SLUG = 10                 # тайрах тэмдгийн талбай, мм
MARK_LEN = 6              # тайрах тэмдгийн урт, мм
MARK_GAP = 3              # тайрах шугамаас зай (= bleed), мм
TARGET_PPI = 300
SOURCE_MIN_PPI = 150      # эх зургийн жинхэнэ нягтшил үүнээс доош орохгүй хэмжээ сонгоно
CMYK_ICC = "/usr/share/color/icc/ghostscript/default_cmyk.icc"

# Зургийн нэр -> хэвлэлд харагдах товч нэр (файлын нэрэнд ашиглана)
NAMES = {
    "promo-master-ai.jpg": "Master-AI-promo",
    "news-a22.jpg": "German-A2.2",
    "news-aupair-2027.jpg": "Aupair-2027",
    "news-branch.jpg": "Salbar-neegdlee",
    "news-call-1.jpg": "Germany-zuny-ajil-1",
    "news-call-2.jpg": "Aupair-Deutschland",
    "news-call-3.jpg": "German-Intensive-A1.2",
    "news-course.jpg": "Online-kurs-A1-C1",
    "news-english.jpg": "Learn-English-B1-B2",
    "news-info.jpg": "Germand-surah-ajillah",
    "news-newyear.jpg": "Shine-jiliin-hungulult",
    "news-poland.jpg": "Polsh-ajliin-bair",
    "news-rent.jpg": "Tureesiin-uruu",
    "news-schedule.jpg": "German-huvaari",
    "news-summer.jpg": "Zuny-ajil-2027",
    "news-summerjob.jpg": "Summerjob-Germany",
    "news-teachers.jpg": "Bagsh-ajild-avna",
}


def crop_marks(c, x0, y0, w, h):
    """Trim хайрцгийн 4 буланд registration өнгөөр тайрах тэмдэг зурна."""
    c.saveState()
    c.setStrokeColorCMYK(1, 1, 1, 1)
    c.setLineWidth(0.25)
    g, L = MARK_GAP * MM, MARK_LEN * MM
    for x in (x0, x0 + w):
        for y in (y0, y0 + h):
            sx = -1 if x == x0 else 1
            sy = -1 if y == y0 else 1
            c.line(x + sx * g, y, x + sx * (g + L), y)   # хэвтээ
            c.line(x, y + sy * g, x, y + sy * (g + L))   # босоо
    c.restoreState()


def slug_text(c, text, x, y):
    c.saveState()
    c.setFillColorCMYK(0, 0, 0, 1)
    c.setFont("Helvetica", 6)
    c.drawString(x, y, text)
    c.restoreState()


def set_boxes(page, pw, ph, tw, th):
    """MediaBox = бүхэл хуудас, BleedBox = trim+3мм, TrimBox = эцсийн хэмжээ."""
    s, b = SLUG * MM, BLEED * MM
    page.mediabox = RectangleObject([0, 0, pw, ph])
    page.cropbox = RectangleObject([0, 0, pw, ph])
    page.bleedbox = RectangleObject([s - b, s - b, s + tw + b, s + th + b])
    page.trimbox = RectangleObject([s, s, s + tw, s + th])


def to_cmyk(src, dst):
    """Ghostscript-ээр CMYK болгож, фонтыг муруй болгоно."""
    subprocess.run([
        "gs", "-q", "-dNOPAUSE", "-dBATCH", "-dSAFER",
        "-sDEVICE=pdfwrite", "-dCompatibilityLevel=1.6",
        "-sColorConversionStrategy=CMYK", "-dProcessColorModel=/DeviceCMYK",
        f"-sOutputICCProfile={CMYK_ICC}",
        "-dNoOutputFonts",
        "-dAutoRotatePages=/None",
        "-dDownsampleColorImages=false", "-dDownsampleGrayImages=false",
        "-dAutoFilterColorImages=false", "-dColorImageFilter=/DCTEncode",
        "-dJPEGQ=95",
        f"-sOutputFile={dst}", src,
    ], check=True)


def restore_boxes(rgb_pdf, cmyk_pdf):
    """gs хайрцгуудыг гээсэн тохиолдолд RGB хувилбараас буцааж тавина."""
    ref = PdfReader(rgb_pdf)
    r = PdfReader(cmyk_pdf)
    w = PdfWriter()
    for p_ref, p in zip(ref.pages, r.pages):
        p.mediabox = p_ref.mediabox
        p.cropbox = p_ref.cropbox
        p.bleedbox = p_ref.bleedbox
        p.trimbox = p_ref.trimbox
        w.add_page(p)
    w.add_metadata({"/Title": ref.metadata.get("/Title", "") if ref.metadata else ""})
    with open(cmyk_pdf, "wb") as f:
        w.write(f)


def image_job(path, idx, tmp):
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    wpx, hpx = im.size
    # Эх нягтшил SOURCE_MIN_PPI-аас доош буухгүй хамгийн том хэмжээ (бүхэл мм)
    tw_mm = int(wpx / SOURCE_MIN_PPI * 25.4)
    th_mm = round(tw_mm * hpx / wpx)
    eff_ppi = wpx / (tw_mm / 25.4)

    # 300 ppi болгож өсгөнө (bleed орсон)
    full_w = round((tw_mm + 2 * BLEED) / 25.4 * TARGET_PPI)
    full_h = round((th_mm + 2 * BLEED) / 25.4 * TARGET_PPI)
    trim_w = round(tw_mm / 25.4 * TARGET_PPI)
    trim_h = round(th_mm / 25.4 * TARGET_PPI)
    up = im.resize((trim_w, trim_h), Image.LANCZOS)
    up = up.filter(ImageFilter.UnsharpMask(radius=1.2, percent=40, threshold=2))
    # Bleed: ирмэгийг толин тусгалаар 3 мм сунгана
    pad_x, pad_y = (full_w - trim_w) // 2, (full_h - trim_h) // 2
    import numpy as np  # noqa: E402
    arr = np.asarray(up)
    arr = np.pad(arr, ((pad_y, full_h - trim_h - pad_y), (pad_x, full_w - trim_w - pad_x), (0, 0)), mode="reflect")
    bled = Image.fromarray(arr)

    tw, th = tw_mm * MM, th_mm * MM
    pw, ph = tw + 2 * SLUG * MM, th + 2 * SLUG * MM
    name = f"{idx:02d}_{NAMES.get(os.path.basename(path), os.path.splitext(os.path.basename(path))[0])}_{tw_mm}x{th_mm}mm"
    rgb_pdf = os.path.join(tmp, name + "_rgb.pdf")
    buf = io.BytesIO()
    bled.save(buf, "JPEG", quality=95, subsampling=0, dpi=(TARGET_PPI, TARGET_PPI))
    buf.seek(0)
    c = canvas.Canvas(rgb_pdf, pagesize=(pw, ph))
    c.setTitle(name)
    s, b = SLUG * MM, BLEED * MM
    c.drawImage(ImageReader(buf), s - b, s - b, tw + 2 * b, th + 2 * b)
    crop_marks(c, s, s, tw, th)
    slug_text(c, f"EXTRA EDU | {name} | trim {tw_mm}x{th_mm} mm | bleed 3 mm | CMYK", s + 5 * MM, s / 3)
    c.showPage()
    c.save()
    # хайрцгууд
    r = PdfReader(rgb_pdf)
    w = PdfWriter()
    set_boxes(r.pages[0], pw, ph, tw, th)
    w.add_page(r.pages[0])
    with open(rgb_pdf, "wb") as f:
        w.write(f)

    dst = os.path.join(OUT, name + "_CMYK.pdf")
    to_cmyk(rgb_pdf, dst)
    restore_boxes(rgb_pdf, dst)
    warn = ""
    if eff_ppi < 250:
        warn = (f"Эх зураг {wpx}x{hpx}px (сошиал медиад зориулсан). Энэ хэмжээнд жинхэнэ нягтшил ~{eff_ppi:.0f} ppi; "
                "300 ppi болгож өсгөсөн. Илүү том хэвлэх бол дизайнерын эх (AI/PSD/Canva) файл шаардлагатай.")
    return dict(file=os.path.basename(dst), source=os.path.basename(path), pages=1,
                trim_mm=f"{tw_mm}x{th_mm}", bleed_mm=BLEED, color="CMYK", image_ppi=TARGET_PPI,
                source_ppi=round(eff_ppi), warning=warn)


def pdf_job(path, idx, tmp):
    src = PdfReader(path)
    # 300 dpi растер — зөвхөн bleed талбарын ирмэгийн өнгийг сунгахад ашиглана
    subprocess.run(["pdftoppm", "-r", str(TARGET_PPI), "-png", path, os.path.join(tmp, "pg")], check=True)
    rasters = sorted(glob.glob(os.path.join(tmp, "pg-*.png")))
    p0 = src.pages[0]
    tw, th = float(p0.mediabox.width), float(p0.mediabox.height)
    pw, ph = tw + 2 * SLUG * MM, th + 2 * SLUG * MM
    s, b = SLUG * MM, BLEED * MM
    bg_pdf = os.path.join(tmp, "bg.pdf")
    c = canvas.Canvas(bg_pdf, pagesize=(pw, ph))
    import numpy as np  # noqa: E402
    for rp in rasters:
        arr = np.asarray(Image.open(rp).convert("RGB"))
        pad = round(BLEED / 25.4 * TARGET_PPI)
        ext = np.pad(arr, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
        # дотор талыг цагаан болгоно (вектор хуудас дээр нь давхарлагдана)
        ext[pad + 2:-pad - 2, pad + 2:-pad - 2] = 255
        buf = io.BytesIO()
        Image.fromarray(ext).save(buf, "JPEG", quality=95, subsampling=0)
        buf.seek(0)
        c.drawImage(ImageReader(buf), s - b, s - b, tw + 2 * b, th + 2 * b)
        crop_marks(c, s, s, tw, th)
        c.showPage()
    c.save()
    bg = PdfReader(bg_pdf)
    w = PdfWriter()
    trim_mm = f"{round(tw / MM)}x{round(th / MM)}"
    for bp, sp in zip(bg.pages, src.pages):
        bp.merge_transformed_page(sp, Transformation().translate(s, s))
        set_boxes(bp, pw, ph, tw, th)
        w.add_page(bp)
    title = (src.metadata or {}).get("/Title", "")
    w.add_metadata({"/Title": title})
    base = os.path.splitext(os.path.basename(path))[0]
    name = f"{idx:02d}_{base}_A4_{len(src.pages)}p"
    rgb_pdf = os.path.join(tmp, name + "_rgb.pdf")
    with open(rgb_pdf, "wb") as f:
        w.write(f)
    dst = os.path.join(OUT, name + "_CMYK.pdf")
    to_cmyk(rgb_pdf, dst)
    restore_boxes(rgb_pdf, dst)
    return dict(file=os.path.basename(dst), source=f"docs/{os.path.basename(path)}", pages=len(src.pages),
                trim_mm=trim_mm + " (A4)", bleed_mm=BLEED, color="CMYK", image_ppi="вектор + зураг",
                source_ppi="", warning="Хуудас 2-ын жижиг зургууд 78–115 ppi (жижиг icon) — хэвлэлд бага зэрэг бүдэг харагдаж магадгүй.")


def proof(files):
    """Бүх файлыг нэг PDF болгож нийлүүлсэн харах хувилбар (proof)."""
    w = PdfWriter()
    for f in files:
        for p in PdfReader(os.path.join(OUT, f)).pages:
            w.add_page(p)
    dst = os.path.join(ROOT, "print", "00_PROOF_buh-failuud.pdf")
    with open(dst, "wb") as fh:
        w.write(fh)


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT)
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        idx = 1
        order = ["promo-master-ai.jpg"] + sorted(f for f in os.listdir(ROOT) if f.startswith("news-") and f.endswith(".jpg"))
        for f in order:
            rows.append(image_job(os.path.join(ROOT, f), idx, tmp))
            print("OK", rows[-1]["file"])
            idx += 1
        for f in sorted(glob.glob(os.path.join(ROOT, "docs", "*.pdf"))):
            d = os.path.join(tmp, f"pdf{idx}")
            os.makedirs(d)
            rows.append(pdf_job(f, idx, d))
            print("OK", rows[-1]["file"])
            idx += 1
    with open(os.path.join(ROOT, "print", "PREFLIGHT.csv"), "w", newline="", encoding="utf-8-sig") as fh:
        wr = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        wr.writeheader()
        wr.writerows(rows)
    proof([r["file"] for r in rows])


if __name__ == "__main__":
    main()
